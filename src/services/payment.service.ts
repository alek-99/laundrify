import { getDatabase, runExclusiveTransaction } from "../database";
import type { PaymentMethod } from "../types/database";

interface PaymentInput {
  orderId: number;
  amount: number;
  method: PaymentMethod;
  referenceNumber?: string;
  notes?: string;
}

/**
 * Catat pembayaran untuk sebuah order.
 *
 * Untuk order yang memakai kuota member, pembayaran harus diarahkan ke
 * order PEMBELIAN PAKET (billing_order_id), bukan ke order pemakaian kuota.
 */
export async function createPayment(input: PaymentInput) {
  const db = await getDatabase();

  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new Error("Nominal pembayaran tidak valid");
  }

  return runExclusiveTransaction(db, async (tx) => {
    const order = await tx.getFirstAsync<{
      id: number;
      order_number: string;
      total: number;
      paid_amount: number;
      status: string;
      deleted_at: string | null;
    }>(
      `SELECT id, order_number, total, paid_amount, status, deleted_at
       FROM orders WHERE id = ?`,
      input.orderId,
    );

    if (!order || order.deleted_at || order.status === "cancelled") {
      throw new Error("Order tidak dapat menerima pembayaran");
    }

    // Total efektif (fallback untuk order lama yang kolom total-nya tersimpan 0)
    let effectiveTotal = Number(order.total) || 0;
    if (effectiveTotal <= 0) {
      const fallback = await tx.getFirstAsync<{ total: number }>(
        `SELECT COALESCE(SUM(
           CASE WHEN oi.item_type = 'package'
             THEN COALESCE(NULLIF(oi.subtotal, 0), NULLIF(oi.price, 0), mp.price, 0)
             ELSE COALESCE(oi.subtotal, 0) END
         ), 0) AS total
         FROM order_items oi
         LEFT JOIN member_packages mp ON mp.id = oi.package_id
         WHERE oi.order_id = ?`,
        input.orderId,
      );
      effectiveTotal = Number(fallback?.total) || 0;
    }

    const paidRow = await tx.getFirstAsync<{ total: number }>(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM payments
       WHERE order_id = ? AND is_void = 0`,
      input.orderId,
    );

    const paidBefore = Math.max(
      Number(paidRow?.total) || 0,
      Number(order.paid_amount) || 0,
    );
    const remaining = Math.max(0, effectiveTotal - paidBefore);

    if (remaining <= 0) {
      throw new Error("Order ini sudah lunas");
    }

    if (input.amount > remaining) {
      throw new Error("Nominal melebihi sisa pembayaran");
    }

    const category = await tx.getFirstAsync<{ id: number }>(
      `SELECT id FROM cash_categories
       WHERE name = 'Pembayaran Laundry'
         AND type = 'income'`,
    );

    if (!category) {
      throw new Error("Kategori pembayaran laundry belum tersedia");
    }

    const payment = await tx.runAsync(
      `INSERT INTO payments (
        order_id, amount, method, reference_number, notes
      ) VALUES (?, ?, ?, ?, ?)`,
      input.orderId,
      input.amount,
      input.method,
      input.referenceNumber ?? null,
      input.notes ?? null,
    );

    await tx.runAsync(
      `INSERT INTO cash_transactions (
        category_id,
        payment_id,
        direction,
        amount,
        description
      ) VALUES (?, ?, 'income', ?, ?)`,
      category.id,
      payment.lastInsertRowId,
      input.amount,
      `Pembayaran order ${order.order_number}`,
    );

    // Sinkronkan kolom pembayaran pada tabel orders
    const paidAfter = paidBefore + input.amount;
    const newStatus = paidAfter >= effectiveTotal ? "paid" : "partial";

    await tx.runAsync(
      `UPDATE orders
       SET total = ?,
           paid_amount = ?,
           payment_status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      effectiveTotal,
      paidAfter,
      newStatus,
      input.orderId,
    );

    return {
      paymentId: payment.lastInsertRowId,
      amount: input.amount,
      remaining: effectiveTotal - paidAfter,
    };
  });
}