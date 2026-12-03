import { getDatabase, runExclusiveTransaction } from "../database";
import {
  findDuplicateCustomerByNameAndPhone,
  findOrCreateCustomer,
} from "../repositories/customer.repository";
import type {
  CreateOrderInput,
  MemberPackage,
  MemberSubscriptionWithBalance,
  Order,
  OrderItem,
  OrderStatus,
  OrderStatusHistory,
  OrderWithDetails,
  Payment,
  PaymentStatus,
  PrintLog,
  Service,
  UpdateOrderInput,
  WhatsAppLog,
} from "../types/database";
import { generateOrderNumber } from "../utils/order-number";
import {
  MAX_CUSTOMER_NAME_LENGTH,
  isValidPhone,
  normalizeName,
  normalizePhone,
} from "../utils/phone";
import { MemberService } from "./member.service";

type OrderTx = Parameters<Parameters<typeof runExclusiveTransaction>[1]>[0];

// =====================================================
// SQL HELPER (dipakai bersama oleh getOrders)
// =====================================================

/** Total order; fallback ke item untuk order lama yang kolom total-nya 0. */
const orderTotalSql = (a: string) => `
  CASE WHEN COALESCE(${a}.total, 0) > 0 THEN ${a}.total
  ELSE COALESCE((
    SELECT SUM(
      CASE WHEN oi.item_type = 'package'
        THEN COALESCE(NULLIF(oi.subtotal, 0), NULLIF(oi.price, 0), mp.price, 0)
        ELSE COALESCE(oi.subtotal, 0) END
    )
    FROM order_items oi
    LEFT JOIN member_packages mp ON mp.id = oi.package_id
    WHERE oi.order_id = ${a}.id
  ), 0) END`;

/** Total dibayar: ledger payments, dengan paid_amount sebagai cadangan. */
const orderPaidSql = (a: string) => `
  MAX(
    COALESCE(${a}.paid_amount, 0),
    COALESCE((
      SELECT SUM(p.amount) FROM payments p
      WHERE p.order_id = ${a}.id AND p.is_void = 0
    ), 0)
  )`;

async function fetchActiveServicesMap(
  tx: OrderTx,
  serviceIds: number[],
): Promise<Map<number, Service>> {
  const uniqueIds = Array.from(new Set(serviceIds.filter((id) => Number.isFinite(id))));
  const map = new Map<number, Service>();
  if (uniqueIds.length === 0) return map;

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const rows = await tx.getAllAsync<Service>(
    `SELECT * FROM services WHERE is_active = 1 AND id IN (${placeholders})`,
    ...uniqueIds,
  );
  for (const row of rows) map.set(row.id, row);
  return map;
}

async function fetchActivePackagesMap(
  tx: OrderTx,
  packageIds: number[],
): Promise<Map<number, MemberPackage>> {
  const uniqueIds = Array.from(new Set(packageIds.filter((id) => Number.isFinite(id))));
  const map = new Map<number, MemberPackage>();
  if (uniqueIds.length === 0) return map;

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const rows = await tx.getAllAsync<MemberPackage>(
    `SELECT * FROM member_packages WHERE is_active = 1 AND id IN (${placeholders})`,
    ...uniqueIds,
  );
  for (const row of rows) map.set(row.id, row);
  return map;
}

async function fetchActiveSubscriptionsMap(
  tx: OrderTx,
  customerId: number,
  subscriptionIds: number[],
): Promise<Map<number, MemberSubscriptionWithBalance>> {
  const uniqueIds = Array.from(new Set(subscriptionIds.filter((id) => Number.isFinite(id))));
  const map = new Map<number, MemberSubscriptionWithBalance>();
  if (uniqueIds.length === 0) return map;

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const rows = await tx.getAllAsync<MemberSubscriptionWithBalance>(
    `SELECT * FROM v_subscription_balance
     WHERE customer_id = ? AND status = 'active' AND id IN (${placeholders})`,
    customerId,
    ...uniqueIds,
  );
  for (const row of rows) map.set(row.id, row);
  return map;
}

/**
 * Tagihan order PEMBELIAN PAKET dari sebuah langganan member.
 * Order yang memakai kuota ditagihkan ke order pembelian paket ini.
 * Mengembalikan null jika langganan tidak punya order pembelian (data lama).
 */
async function resolvePackageBilling(tx: OrderTx, subscriptionId: number) {
  const sub = await tx.getFirstAsync<{
    purchase_order_id: number | null;
    price_paid: number;
  }>(
    `SELECT purchase_order_id, price_paid FROM member_subscriptions WHERE id = ?`,
    subscriptionId,
  );
  if (!sub?.purchase_order_id) return null;

  const po = await tx.getFirstAsync<{
    id: number;
    order_number: string;
    total: number;
    paid_amount: number;
  }>(
    `SELECT id, order_number, total, paid_amount FROM orders WHERE id = ?`,
    sub.purchase_order_id,
  );
  if (!po) return null;

  const pay = await tx.getFirstAsync<{ total: number }>(
    `SELECT COALESCE(SUM(amount), 0) AS total
     FROM payments WHERE order_id = ? AND is_void = 0`,
    po.id,
  );

  let total = Number(po.total) || 0;
  if (total <= 0) total = Number(sub.price_paid) || 0;

  return {
    orderId: po.id,
    orderNumber: po.order_number,
    total,
    paid: Math.max(Number(po.paid_amount) || 0, Number(pay?.total) || 0),
  };
}

export async function createOrder(input: CreateOrderInput) {
  const db = await getDatabase();

  if (!input.items || !input.items.length) {
    throw new Error("Order harus memiliki minimal satu item");
  }

  return runExclusiveTransaction(db, async (tx) => {
    // 1. RESOLVE / BUAT PELANGGAN
    let customerId: number | null = null;
    let customerName: string | null = null;
    let customerPhone: string | null = null;

    if (typeof input.customer_id === "number") {
      const customer = await tx.getFirstAsync<{
        id: number;
        name: string;
        phone: string | null;
      }>(
        `SELECT id, name, phone FROM customers WHERE id = ? AND deleted_at IS NULL`,
        input.customer_id,
      );
      if (!customer) throw new Error("Pelanggan tidak ditemukan");
      customerId = customer.id;
      customerName = customer.name;
      customerPhone = customer.phone;
    } else {
      const name = normalizeName(input.customer_name);
      if (!name) {
        throw new Error("Pilih pelanggan atau isi nama pelanggan baru");
      }
      if (name.length > MAX_CUSTOMER_NAME_LENGTH) {
        throw new Error(
          `Nama pelanggan maksimal ${MAX_CUSTOMER_NAME_LENGTH} karakter`,
        );
      }
      const phone = normalizePhone(input.customer_phone);
      if (phone && !isValidPhone(phone)) {
        throw new Error("Nomor WhatsApp tidak valid (8-15 digit)");
      }
      if (phone) {
        const duplicateCustomer = await findDuplicateCustomerByNameAndPhone(
          name,
          phone,
          tx,
        );

        if (duplicateCustomer) {
          throw new Error(
            `Pelanggan "${name}" dengan nomor ${phone} sudah terdaftar. Silakan pilih dari daftar pelanggan.`,
          );
        }
      }
      // Otomatis simpan ke tabel customers (Laundrify v2)
      const customer = await findOrCreateCustomer(name, phone, tx);
      customerId = customer.id;
      customerName = customer.name;
      customerPhone = customer.phone;
    }

    // Batch-load semua referensi item sebelum loop untuk mencegah N+1 queries
    const packageIds: number[] = [];
    const serviceIds: number[] = [];
    const subscriptionIds: number[] = [];
    for (const item of input.items) {
      if (item.item_type === "package" || (item.package_id && !item.service_id)) {
        packageIds.push(Number(item.package_id));
      } else {
        if (item.service_id) serviceIds.push(Number(item.service_id));
        if (item.use_subscription_id) subscriptionIds.push(Number(item.use_subscription_id));
      }
    }

    if (subscriptionIds.length > 0 && !customerId) {
      throw new Error("Order member harus menggunakan pelanggan terdaftar.");
    }

    const [pkgMap, svcMap, subMap] = await Promise.all([
      fetchActivePackagesMap(tx, packageIds),
      fetchActiveServicesMap(tx, serviceIds),
      customerId && subscriptionIds.length > 0
        ? fetchActiveSubscriptionsMap(tx, customerId, subscriptionIds)
        : Promise.resolve(new Map<number, MemberSubscriptionWithBalance>()),
    ]);

    // 2. PROSES ITEM ORDER & PEMAKAIAN KUOTA
    const processedItems: {
      item_type: "service" | "package";
      service_id: number | null;
      package_id: number | null;
      service_name: string;
      unit: string;
      quantity: number;
      price: number;
      subtotal: number;
      paid_by_subscription_id: number | null;
      notes: string | null;
      quota_usage_kg?: number;
      subscription_id_for_usage?: number;
    }[] = [];

    let subtotal = 0;
    let memberDiscount = 0;
    let createdSubscriptionPackage: MemberPackage | null = null;
    const usedInCurrentTx: Record<number, number> = {};

    for (const item of input.items) {
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
        throw new Error("Jumlah item tidak valid");
      }

      // Beli paket member baru
      if (item.item_type === "package" || (item.package_id && !item.service_id)) {
        const pkg = pkgMap.get(Number(item.package_id));
        if (!pkg) throw new Error("Paket member tidak ditemukan");

        const lineSubtotal = pkg.price;
        subtotal += lineSubtotal;

        processedItems.push({
          item_type: "package",
          service_id: null,
          package_id: pkg.id,
          service_name: pkg.name,
          unit: "paket",
          quantity: 1,
          price: pkg.price,
          subtotal: lineSubtotal,
          paid_by_subscription_id: null,
          notes: item.notes ?? null,
        });

        createdSubscriptionPackage = pkg;
        continue;
      }

      // ORDER KHUSUS MEMBER: HANYA INPUT TOTAL KG
      if (item.use_subscription_id && !item.service_id) {
        const sub = subMap.get(Number(item.use_subscription_id));
        if (!sub) {
          throw new Error("Membership tidak aktif atau tidak ditemukan.");
        }

        const alreadyUsed = usedInCurrentTx[sub.id] || 0;
        const available = Math.max(0, sub.remaining_kg - alreadyUsed);

        if (available < 5) {
          throw new Error(
            `Sisa kuota membership hanya ${available} KG. Minimal penggunaan adalah 5 KG.`,
          );
        }

        if (item.quantity < 5) {
          throw new Error("Minimal penggunaan kuota member adalah 5 KG.");
        }

        if (item.quantity > available) {
          throw new Error(
            `Jumlah ${item.quantity} KG melebihi sisa kuota ${available} KG.`,
          );
        }

        processedItems.push({
          item_type: "service",
          service_id: null,
          package_id: null,
          service_name: `Laundry Member - ${sub.package_name}`,
          unit: "KG",
          quantity: item.quantity,
          price: 0,
          subtotal: 0,
          paid_by_subscription_id: sub.id,
          notes: item.notes ?? "Order menggunakan kuota membership",
          quota_usage_kg: item.quantity,
          subscription_id_for_usage: sub.id,
        });

        usedInCurrentTx[sub.id] = alreadyUsed + item.quantity;
        continue;
      }

      // Layanan biasa
      const svc = svcMap.get(Number(item.service_id));
      if (!svc) {
        throw new Error(`Layanan ${item.service_id} tidak ditemukan`);
      }

      // CEK PENGGUNAAN KUOTA PADA LAYANAN REGULER
      if (item.use_subscription_id) {
        if (!customerId) {
          throw new Error("Membership harus menggunakan pelanggan terdaftar.");
        }

        if (svc.category !== "kiloan" || !svc.package_type) {
          throw new Error("Kuota member hanya berlaku untuk layanan kiloan.");
        }

        const sub = subMap.get(Number(item.use_subscription_id));
        if (!sub) {
          throw new Error("Membership tidak aktif atau tidak ditemukan.");
        }

        if (svc.package_type !== sub.package_type) {
          throw new Error(
            `Tipe paket layanan ${svc.package_type} tidak sesuai dengan membership ${sub.package_type}.`,
          );
        }

        const alreadyUsed = usedInCurrentTx[sub.id] || 0;
        const available = Math.max(0, sub.remaining_kg - alreadyUsed);

        if (available < 5) {
          throw new Error("Sisa kuota membership kurang dari 5 KG.");
        }

        if (item.quantity < 5) {
          throw new Error("Minimal penggunaan kuota member adalah 5 KG.");
        }

        if (item.quantity > available) {
          throw new Error(
            `Kuota tidak mencukupi. Sisa kuota hanya ${available} KG.`,
          );
        }

        const lineSubtotal = Math.round(item.quantity * svc.price);

        subtotal += lineSubtotal;
        memberDiscount += lineSubtotal;

        processedItems.push({
          item_type: "service",
          service_id: svc.id,
          package_id: null,
          service_name: svc.name,
          unit: svc.unit,
          quantity: item.quantity,
          price: svc.price,
          subtotal: lineSubtotal,
          paid_by_subscription_id: sub.id,
          notes: item.notes ?? null,
          quota_usage_kg: item.quantity,
          subscription_id_for_usage: sub.id,
        });

        usedInCurrentTx[sub.id] = alreadyUsed + item.quantity;
        continue;
      }

      // Layanan reguler (tanpa kuota)
      const lineSubtotal = Math.round(item.quantity * svc.price);
      subtotal += lineSubtotal;

      processedItems.push({
        item_type: "service",
        service_id: svc.id,
        package_id: null,
        service_name: svc.name,
        unit: svc.unit,
        quantity: item.quantity,
        price: svc.price,
        subtotal: lineSubtotal,
        paid_by_subscription_id: null,
        notes: item.notes ?? null,
      });
    }

    // 3. HITUNG DISKON & TOTAL
    const discount = Math.max(0, input.discount ?? 0);
    const maxDiscount = subtotal - memberDiscount;

    if (discount > maxDiscount) {
      throw new Error(
        "Diskon manual tidak boleh melebihi sisa total setelah diskon kuota",
      );
    }

    const total = Math.max(0, subtotal - memberDiscount - discount);

    // 4. PEMBAYARAN AWAL
    // Order kuota murni (total sendiri 0): pembayaran masuk ke tagihan
    // order pembelian paket member, bukan ke order ini.
    const isQuotaOnlyOrder =
      total === 0 &&
      Object.keys(usedInCurrentTx).length > 0 &&
      !createdSubscriptionPackage;

    const quotaBilling = isQuotaOnlyOrder
      ? await resolvePackageBilling(tx, Number(Object.keys(usedInCurrentTx)[0]))
      : null;

    const payableTotal = quotaBilling
      ? Math.max(0, quotaBilling.total - quotaBilling.paid)
      : total;

    let paidAmount = 0;
    let paymentStatus: PaymentStatus = total === 0 ? "paid" : "unpaid";

    if (input.initial_payment && input.initial_payment.amount > 0) {
      if (input.initial_payment.amount > payableTotal) {
        throw new Error(
          quotaBilling
            ? "Nominal pembayaran melebihi sisa tagihan paket member"
            : "Nominal pembayaran tidak boleh melebihi total pesanan",
        );
      }
      if (!quotaBilling) {
        paidAmount = input.initial_payment.amount;
        paymentStatus = paidAmount >= total ? "paid" : "partial";
      }
    }

    // 5. SIMPAN PESANAN
    const orderNumber = generateOrderNumber();

    const orderRes = await tx.runAsync(
      `INSERT INTO orders (
        order_number,
        customer_id,
        customer_name,
        customer_phone,
        estimated_completion,
        status,
        payment_status,
        subtotal,
        member_discount,
        discount,
        total,
        paid_amount,
        notes
      ) VALUES (?, ?, ?, ?, ?, 'received', ?, ?, ?, ?, ?, ?, ?)`,
      orderNumber,
      customerId,
      customerName,
      customerPhone,
      input.estimated_completion ?? null,
      paymentStatus,
      subtotal,
      memberDiscount,
      discount,
      total,
      paidAmount,
      input.notes ?? null,
    );

    const orderId = orderRes.lastInsertRowId;

    // 6. SIMPAN ORDER ITEMS & CATAT MEMBER USAGES
    for (const it of processedItems) {
      const itemRes = await tx.runAsync(
        `INSERT INTO order_items (
          order_id,
          item_type,
          service_id,
          package_id,
          service_name,
          unit,
          quantity,
          price,
          subtotal,
          paid_by_subscription_id,
          notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        orderId,
        it.item_type,
        it.service_id,
        it.package_id,
        it.service_name,
        it.unit,
        it.quantity,
        it.price,
        it.subtotal,
        it.paid_by_subscription_id,
        it.notes,
      );

      const orderItemId = itemRes.lastInsertRowId;

      if (it.quota_usage_kg && it.subscription_id_for_usage) {
        await tx.runAsync(
          `INSERT INTO member_usages (
            subscription_id,
            order_id,
            order_item_id,
            kg_used,
            used_at
          ) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`,
          it.subscription_id_for_usage,
          orderId,
          orderItemId,
          it.quota_usage_kg,
        );
      }
    }

    // 7. PERBARUI STATUS LANGGANAN JIKA KUOTA HABIS (USED_UP)
    for (const [subIdStr, usedKg] of Object.entries(usedInCurrentTx)) {
      const subId = Number(subIdStr);
      const sub = subMap.get(subId);
      if (sub && sub.remaining_kg - usedKg <= 0) {
        await tx.runAsync(
          `UPDATE member_subscriptions SET status = 'used_up', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          subId,
        );
      }
    }

    // 8. JIKA BELI PAKET MEMBER: BUAT LANGGANAN BARU
    let createdSubscriptionId: number | null = null;
    if (createdSubscriptionPackage && customerId) {
      const memberNo = await MemberService.generateMemberNo(tx);
      const subRes = await tx.runAsync(
        `INSERT INTO member_subscriptions (
          member_no,
          customer_id,
          package_id,
          package_name,
          package_type,
          quota_kg,
          price_paid,
          start_date,
          purchase_order_id,
          status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, 'active')`,
        memberNo,
        customerId,
        createdSubscriptionPackage.id,
        createdSubscriptionPackage.name,
        createdSubscriptionPackage.package_type,
        createdSubscriptionPackage.quota_kg,
        createdSubscriptionPackage.price,
        orderId,
      );
      createdSubscriptionId = subRes.lastInsertRowId;
    }

    // 9. SIMPAN PEMBAYARAN AWAL & KAS
    // Order reguler / pembelian paket: dibayar ke order ini.
    // Order kuota: dibayar ke order pembelian paket (quotaBilling).
    const billingTotal = quotaBilling ? quotaBilling.total : total;
    let billingPaid = quotaBilling ? quotaBilling.paid : paidAmount;

    if (input.initial_payment && input.initial_payment.amount > 0) {
      const amount = input.initial_payment.amount;
      const targetOrderId = quotaBilling ? quotaBilling.orderId : orderId;
      const targetOrderNumber = quotaBilling ? quotaBilling.orderNumber : orderNumber;

      const payRes = await tx.runAsync(
        `INSERT INTO payments (
          order_id, amount, method, reference_number, notes
        ) VALUES (?, ?, ?, ?, ?)`,
        targetOrderId,
        amount,
        input.initial_payment.method,
        input.initial_payment.reference_number ?? null,
        input.initial_payment.notes ??
          (quotaBilling
            ? "Pembayaran tagihan paket saat pakai kuota"
            : "Pembayaran saat buat order"),
      );

      const cashCat = await tx.getFirstAsync<{ id: number }>(
        `SELECT id FROM cash_categories WHERE name = 'Pembayaran Laundry' AND type = 'income'`,
      );

      if (cashCat) {
        await tx.runAsync(
          `INSERT INTO cash_transactions (
            category_id, payment_id, direction, amount, description
          ) VALUES (?, ?, 'income', ?, ?)`,
          cashCat.id,
          payRes.lastInsertRowId,
          amount,
          `Pembayaran order ${targetOrderNumber}`,
        );
      }

      if (quotaBilling) {
        billingPaid += amount;
        await tx.runAsync(
          `UPDATE orders
           SET paid_amount = ?,
               payment_status = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          billingPaid,
          billingPaid >= billingTotal ? "paid" : "partial",
          quotaBilling.orderId,
        );
      }
    }

    // 10. CATAT RIWAYAT STATUS
    await tx.runAsync(
      `INSERT INTO order_status_history (
        order_id, old_status, new_status, notes
      ) VALUES (?, NULL, 'received', 'Order dibuat')`,
      orderId,
    );

    // 11. UPDATE JUMLAH ORDER PELANGGAN
    if (customerId) {
      await tx.runAsync(
        `UPDATE customers
         SET total_orders = total_orders + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        customerId,
      );
    }

    const billingStatus: PaymentStatus =
      billingPaid >= billingTotal ? "paid" : billingPaid > 0 ? "partial" : "unpaid";

    return {
      id: orderId,
      order_number: orderNumber,
      customer_id: customerId,
      customer_name: customerName,
      customer_phone: customerPhone,
      subtotal,
      member_discount: memberDiscount,
      discount,
      // total/paid mengikuti tagihan efektif (paket untuk order kuota)
      total: billingTotal,
      own_total: total,
      paid_amount: billingPaid,
      payment_status: billingStatus,
      created_subscription_id: createdSubscriptionId,
    };
  });
}

export async function updateOrder(id: number, input: UpdateOrderInput) {
  const db = await getDatabase();

  return runExclusiveTransaction(db, async (tx) => {
    const order = await tx.getFirstAsync<{
      id: number;
      customer_id: number | null;
      customer_name: string | null;
      customer_phone: string | null;
      subtotal: number;
      member_discount: number;
      discount: number;
      total: number;
      paid_amount: number;
      status: OrderStatus;
      deleted_at: string | null;
    }>(
      `SELECT id, customer_id, customer_name, customer_phone,
              subtotal, member_discount, discount, total, paid_amount, status, deleted_at
       FROM orders WHERE id = ?`,
      id,
    );

    if (!order || order.deleted_at) {
      throw new Error("Order tidak ditemukan");
    }

    if (["completed", "cancelled"].includes(order.status)) {
      throw new Error("Order selesai atau dibatalkan tidak bisa diedit");
    }

    const paid = await tx.getFirstAsync<{ total: number }>(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM payments WHERE order_id = ? AND is_void = 0`,
      id,
    );
    const currentPaid = paid?.total ?? order.paid_amount;

    let newSubtotal: number;
    let newDiscount: number;
    let newTotal: number;
    const preservedMemberDiscount = order.member_discount ?? 0;

    if (input.items !== undefined) {
      if (!input.items.length) {
        throw new Error("Order harus memiliki minimal satu item");
      }

      const svcMap = await fetchActiveServicesMap(
        tx,
        input.items.map((item) => Number(item.service_id)),
      );

      newSubtotal = 0;
      const newItems = [];

      for (const item of input.items) {
        if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
          throw new Error("Jumlah item tidak valid");
        }

        const service = svcMap.get(Number(item.service_id));
        if (!service) throw new Error("Layanan tidak ditemukan");

        const lineTotal = Math.round(item.quantity * service.price);
        newSubtotal += lineTotal;

        newItems.push({ ...item, service, lineTotal });
      }

      newDiscount = input.discount ?? 0;
      if (newDiscount < 0 || preservedMemberDiscount + newDiscount > newSubtotal) {
        throw new Error("Diskon tidak valid");
      }

      newTotal = newSubtotal - preservedMemberDiscount - newDiscount;

      if (newTotal < currentPaid) {
        throw new Error(
          "Total baru lebih kecil dari pembayaran yang sudah diterima",
        );
      }

      await tx.runAsync(`DELETE FROM order_items WHERE order_id = ?`, id);

      for (const item of newItems) {
        await tx.runAsync(
          `INSERT INTO order_items
           (order_id, service_id, service_name, unit,
            quantity, price, subtotal, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          item.service.id,
          item.service.name,
          item.service.unit,
          item.quantity,
          item.service.price,
          item.lineTotal,
          item.notes ?? null,
        );
      }
    } else {
      newSubtotal = order.subtotal;
      newDiscount = input.discount ?? order.discount;

      if (newDiscount < 0 || preservedMemberDiscount + newDiscount > newSubtotal) {
        throw new Error("Diskon tidak valid");
      }

      newTotal = newSubtotal - preservedMemberDiscount - newDiscount;

      if (newTotal < currentPaid) {
        throw new Error("Total baru lebih kecil dari pembayaran");
      }
    }

    const paymentStatus: PaymentStatus =
      currentPaid >= newTotal ? "paid" : currentPaid > 0 ? "partial" : "unpaid";

    await tx.runAsync(
      `UPDATE orders SET
        subtotal = ?,
        discount = ?,
        total = ?,
        paid_amount = ?,
        payment_status = ?,
        estimated_completion = COALESCE(?, estimated_completion),
        notes = COALESCE(?, notes),
        updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      newSubtotal,
      newDiscount,
      newTotal,
      currentPaid,
      paymentStatus,
      input.estimated_completion ?? null,
      input.notes ?? null,
      id,
    );

    return {
      id,
      subtotal: newSubtotal,
      discount: newDiscount,
      total: newTotal,
    };
  });
}

/**
 * State machine transisi status pesanan (Laundrify v2):
 * received (Diterima) -> processing (Diproses) -> ready (SiapDiambil) -> completed (Selesai)
 */
export async function updateOrderStatus(
  id: number,
  newStatus: OrderStatus,
  notes?: string,
) {
  const db = await getDatabase();

  return runExclusiveTransaction(db, async (tx) => {
    const order = await tx.getFirstAsync<{
      status: OrderStatus;
      deleted_at: string | null;
    }>(`SELECT status, deleted_at FROM orders WHERE id = ?`, id);

    if (!order || order.deleted_at) {
      throw new Error("Order tidak ditemukan");
    }

    if (order.status === "completed") {
      throw new Error("Pesanan yang sudah selesai tidak dapat diubah statusnya");
    }

    const isCompleted = newStatus === "completed";

    await tx.runAsync(
      `UPDATE orders
       SET status = ?,
           completed_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE completed_at END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      newStatus,
      isCompleted ? 1 : 0,
      id,
    );

    await tx.runAsync(
      `INSERT INTO order_status_history
       (order_id, old_status, new_status, notes)
       VALUES (?, ?, ?, ?)`,
      id,
      order.status,
      newStatus,
      notes ?? null,
    );

    return true;
  });
}

export const changeOrderStatus = updateOrderStatus;

export async function deleteOrder(id: number) {
  const db = await getDatabase();

  const result = await db.runAsync(
    `UPDATE orders
     SET deleted_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
       AND deleted_at IS NULL
       AND status != 'completed'
       AND NOT EXISTS (
         SELECT 1 FROM payments
         WHERE payments.order_id = orders.id
         AND payments.is_void = 0
       )`,
    id,
  );

  if (!result.changes) {
    throw new Error(
      "Order tidak ditemukan atau sudah memiliki pembayaran / berstatus final",
    );
  }

  return true;
}

export async function getOrderById(id: number): Promise<
  | (OrderWithDetails & {
    is_manual_customer: number;
    is_quota_order: boolean;
    own_total: number;
    billing_order_id: number | null;
    billing_order_number: string | null;
    created_subscription?: { id: number; member_no: string; package_name: string } | null;
    print_logs?: PrintLog[];
    whatsapp_logs?: WhatsAppLog[];
  })
  | null
> {
  const db = await getDatabase();

  const order = await db.getFirstAsync<
    Order & {
      is_manual_customer: number;
    }
  >(
    `SELECT o.id, o.order_number, o.customer_id, o.order_date,
            o.estimated_completion, o.completed_at, o.status,
            o.payment_status, o.subtotal, o.member_discount, o.discount,
            CASE
              WHEN COALESCE(o.total, 0) > 0 THEN o.total
              ELSE COALESCE((
                SELECT SUM(
                    CASE
                      WHEN oi.item_type = 'package' THEN
                        COALESCE(NULLIF(oi.subtotal, 0), NULLIF(oi.price, 0), mp.price, 0)
                      ELSE COALESCE(oi.subtotal, 0)
                    END
                  )
                  FROM order_items oi
                  LEFT JOIN member_packages mp ON mp.id = oi.package_id
                  WHERE oi.order_id = o.id
              ), 0)
            END AS total,
            o.paid_amount, o.notes, o.created_at, o.updated_at, o.deleted_at,
            COALESCE(c.name, o.customer_name, 'Pelanggan umum') AS customer_name,
            COALESCE(c.phone, o.customer_phone) AS customer_phone,
            CASE WHEN o.customer_id IS NULL THEN 1 ELSE 0 END AS is_manual_customer
     FROM orders o
     LEFT JOIN customers c ON c.id = o.customer_id
     WHERE o.id = ? AND o.deleted_at IS NULL`,
    id,
  );

  if (!order) return null;

  const [items, payments, statusHistory, createdSub, printLogs, waLogs, memberUsageDetails] =
    await Promise.all([
      db.getAllAsync<OrderItem>(
        `SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`,
        id,
      ),
      db.getAllAsync<Payment>(
        `SELECT * FROM payments WHERE order_id = ? AND is_void = 0 ORDER BY payment_date DESC`,
        id,
      ),
      db.getAllAsync<OrderStatusHistory>(
        `SELECT * FROM order_status_history WHERE order_id = ? ORDER BY created_at ASC`,
        id,
      ),
      db.getFirstAsync<{ id: number; member_no: string; package_name: string }>(
        `SELECT id, member_no, package_name FROM member_subscriptions WHERE purchase_order_id = ?`,
        id,
      ),
      db.getAllAsync<PrintLog>(
        `SELECT * FROM print_logs WHERE order_id = ? ORDER BY printed_at DESC`,
        id,
      ),
      db.getAllAsync<WhatsAppLog>(
        `SELECT * FROM whatsapp_logs WHERE order_id = ? ORDER BY created_at DESC`,
        id,
      ),
      db.getAllAsync<{
        subscription_id: number;
        member_no: string;
        package_name: string;
        quota_kg: number;
        used_kg: number;
        remaining_kg: number;
        order_kg_used: number;
        package_total: number;
        package_paid: number;
        package_remaining: number;
        package_payment_status: "paid" | "partial" | "unpaid";
        package_order_id: number | null;
        package_order_number: string | null;
      }>(
        `SELECT
           u.subscription_id,
           vsb.member_no,
           vsb.package_name,
           vsb.quota_kg,
           vsb.used_kg,
           vsb.remaining_kg,
           COALESCE(SUM(u.kg_used), 0) AS order_kg_used,
           COALESCE(NULLIF(po.total, 0), s.price_paid, 0) AS package_total,
           CASE
             WHEN s.purchase_order_id IS NULL THEN COALESCE(s.price_paid, 0)
             ELSE MAX(COALESCE(pay.total_paid, 0), COALESCE(po.paid_amount, 0))
           END AS package_paid,
           CASE
             WHEN s.purchase_order_id IS NULL THEN 0
             ELSE MAX(
               0,
               COALESCE(NULLIF(po.total, 0), s.price_paid, 0) -
               MAX(COALESCE(pay.total_paid, 0), COALESCE(po.paid_amount, 0))
             )
           END AS package_remaining,
           CASE
             WHEN s.purchase_order_id IS NULL THEN 'paid'
             WHEN MAX(COALESCE(pay.total_paid, 0), COALESCE(po.paid_amount, 0)) >= COALESCE(NULLIF(po.total, 0), s.price_paid, 0) THEN 'paid'
             WHEN MAX(COALESCE(pay.total_paid, 0), COALESCE(po.paid_amount, 0)) > 0 THEN 'partial'
             ELSE 'unpaid'
           END AS package_payment_status,
           s.purchase_order_id AS package_order_id,
           po.order_number AS package_order_number
         FROM member_usages u
         JOIN v_subscription_balance vsb ON vsb.id = u.subscription_id
         JOIN member_subscriptions s ON s.id = u.subscription_id
         LEFT JOIN orders po ON po.id = s.purchase_order_id
         LEFT JOIN (
           SELECT order_id, SUM(amount) AS total_paid
           FROM payments
           WHERE is_void = 0
           GROUP BY order_id
         ) pay ON pay.order_id = po.id
         WHERE u.order_id = ? AND u.is_void = 0
         GROUP BY
           u.subscription_id,
           vsb.member_no,
           vsb.package_name,
           vsb.quota_kg,
           vsb.used_kg,
           vsb.remaining_kg,
           s.purchase_order_id,
           s.price_paid,
           po.total,
           po.paid_amount,
           po.order_number,
           pay.total_paid`,
        id,
      ),
    ]);

  // Pembayaran valid diambil dari ledger payments. paid_amount dipakai sebagai
  // fallback untuk data lama yang belum memiliki baris payments.
  const paymentTotal = payments.reduce(
    (sum, payment) => sum + Math.max(0, Number(payment.amount) || 0),
    0,
  );
  const ownPaid = Math.max(0, paymentTotal, Number(order.paid_amount) || 0);
  const ownTotal = Math.max(0, Number(order.total) || 0);

  // Order kuota (total sendiri 0): tagihan mengikuti order pembelian paket.
  const isQuotaOrder = memberUsageDetails.length > 0 && ownTotal === 0;

  let billingTotal = ownTotal;
  let billingPaid = ownPaid;
  let billingOrderId: number | null = order.id;
  let billingOrderNumber: string | null = order.order_number;

  if (isQuotaOrder) {
    billingTotal = memberUsageDetails.reduce(
      (sum, d) => sum + (Number(d.package_total) || 0),
      0,
    );
    billingPaid = memberUsageDetails.reduce(
      (sum, d) => sum + (Number(d.package_paid) || 0),
      0,
    );
    const target =
      memberUsageDetails.find((d) => d.package_remaining > 0 && d.package_order_id) ??
      memberUsageDetails.find((d) => d.package_order_id);
    billingOrderId = target?.package_order_id ?? null;
    billingOrderNumber = target?.package_order_number ?? null;
  }

  const billingRemaining = Math.max(0, billingTotal - billingPaid);
  const billingStatus: PaymentStatus =
    billingRemaining <= 0 ? "paid" : billingPaid > 0 ? "partial" : "unpaid";

  return {
    ...order,
    total: billingTotal,
    own_total: ownTotal,
    items,
    payments,
    paid: billingPaid,
    remaining: billingRemaining,
    payment_status: billingStatus,
    is_quota_order: isQuotaOrder,
    billing_order_id: billingOrderId,
    billing_order_number: billingOrderNumber,
    status_history: statusHistory,
    member_usage_details: memberUsageDetails,
    created_subscription: createdSub ?? null,
    print_logs: printLogs,
    whatsapp_logs: waLogs,
  };
}

export async function getOrders(options?: {
  search?: string;
  status?: OrderStatus;
  limit?: number;
  offset?: number;
}) {
  const db = await getDatabase();

  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
  const offset = Math.max(options?.offset ?? 0, 0);
  const search = options?.search?.trim() ?? "";

  const conditions = ["o.deleted_at IS NULL"];
  const params: (string | number)[] = [];

  if (options?.status) {
    conditions.push("o.status = ?");
    params.push(options.status);
  }

  if (search) {
    const escaped = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    conditions.push(
      `(o.order_number LIKE ? ESCAPE '\\'
        OR COALESCE(c.name, o.customer_name, '') LIKE ? ESCAPE '\\'
        OR COALESCE(c.phone, o.customer_phone, '') LIKE ? ESCAPE '\\')`,
    );
    params.push(escaped, escaped, escaped);
  }

  const rows = await db.getAllAsync<any>(
    `SELECT x.*,
       CASE WHEN x.is_quota_order = 1 AND x.own_total = 0
            THEN x.pkg_total ELSE x.own_total END AS total,
       CASE WHEN x.is_quota_order = 1 AND x.own_total = 0
            THEN x.pkg_paid ELSE x.own_paid END AS paid
     FROM (
       SELECT
         o.id, o.order_number, o.customer_id, o.order_date,
         o.estimated_completion, o.completed_at, o.status,
         o.subtotal, o.member_discount, o.discount, o.notes,
         o.created_at, o.updated_at,
         COALESCE(c.name, o.customer_name, 'Pelanggan umum') AS customer_name,
         COALESCE(c.phone, o.customer_phone) AS customer_phone,
         CASE WHEN o.customer_id IS NULL THEN 1 ELSE 0 END AS is_manual_customer,
         CASE WHEN ql.order_id IS NULL THEN 0 ELSE 1 END AS is_quota_order,
         ql.purchase_order_id AS package_order_id,
         po.order_number AS package_order_number,
         ${orderTotalSql("o")} AS own_total,
         ${orderPaidSql("o")} AS own_paid,
         CASE WHEN po.id IS NULL THEN 0 ELSE ${orderTotalSql("po")} END AS pkg_total,
         CASE WHEN po.id IS NULL THEN 0 ELSE ${orderPaidSql("po")} END AS pkg_paid
       FROM orders o
       LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN (
         SELECT u.order_id, MIN(s.purchase_order_id) AS purchase_order_id
         FROM member_usages u
         JOIN member_subscriptions s ON s.id = u.subscription_id
         WHERE u.is_void = 0
         GROUP BY u.order_id
       ) ql ON ql.order_id = o.id
       LEFT JOIN orders po ON po.id = ql.purchase_order_id
       WHERE ${conditions.join(" AND ")}
     ) x
     ORDER BY x.order_date DESC, x.id DESC
     LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );

  return rows.map((r) => {
    const total = Math.max(0, Number(r.total) || 0);
    const paid = Math.max(0, Number(r.paid) || 0);
    const remaining = Math.max(0, total - paid);
    return {
      ...r,
      total,
      paid,
      remaining,
      is_quota_order: r.is_quota_order === 1,
      payment_status: remaining <= 0 ? "paid" : paid > 0 ? "partial" : "unpaid",
    };
  });
}