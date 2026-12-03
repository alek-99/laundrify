
import { getAllSettings } from "../repositories/settings.repository";
import type { OrderWithDetails } from "../types/database";
import { WhatsAppService } from "./whatsapp.service";

const DIVIDER = "--------------------";
const ZERO_WIDTH_SPACE = "\u200B";

function money(amount: number): string {
  return "Rp " + (amount || 0).toLocaleString("id-ID");
}

/**
 * Hindari pemicu formatting otomatis WhatsApp di dalam teks dinamis.
 */
function safePlainText(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) return "";

  return String(value)
    .replace(/[*_~`]/g, (ch) => `${ch}${ZERO_WIDTH_SPACE}`)
    .replace(/^([*\-+>]|\d+\.)(\s)/gm, `$1${ZERO_WIDTH_SPACE}$2`)
    .trim();
}

/**
 * Membuat baris invoice dengan tanda titik dua sejajar.
 * Menggunakan monospace WhatsApp agar alignment konsisten.
 */
function formatAlignedRows(rows: [string, string][]): string {
  if (rows.length === 0) return "";

  const maxLabel = Math.max(...rows.map(([label]) => label.length));

  const content = rows
    .map(([label, value]) => {
      return `${label.padEnd(maxLabel)} : ${value}`;
    })
    .join("\n");

  return "```\n" + content + "\n```";
}

type PackagePaymentInfo = {
  package_total?: number;
  package_paid?: number;
  package_remaining?: number;
  package_payment_status?: "paid" | "partial" | "unpaid";
  package_order_number?: string | null;
};

function packagePaymentLabel(status?: string): string {
  if (status === "paid") return "LUNAS";
  if (status === "partial") return "SEBAGIAN (BELUM LUNAS)";
  return "BELUM BAYAR";
}

function isMemberOrder(order: OrderWithDetails): boolean {
  return (
    (order.member_usage_details?.length ?? 0) > 0 ||
    Boolean(order.created_subscription) ||
    order.items.some(
      (item) =>
        Boolean(item.paid_by_subscription_id) ||
        item.item_type === "package",
    )
  );
}

function buildCommonInvoiceParts(
  order: OrderWithDetails,
  settingsMap?: Record<string, string>,
) {
  const laundryName = safePlainText(
    settingsMap?.laundry_name ||
      settingsMap?.business_name ||
      "Laundrify",
  ).toUpperCase();

  const laundryPhone = safePlainText(
    settingsMap?.laundry_phone ||
      settingsMap?.business_phone ||
      "",
  );

  const laundryAddress = safePlainText(settingsMap?.laundry_address || "");
  const bankName = safePlainText(settingsMap?.bank_name || "");
  const bankNumber = safePlainText(settingsMap?.bank_account_number || "");
  const bankHolder = safePlainText(settingsMap?.bank_account_holder || "");

  const paymentStatusIndo: Record<string, string> = {
    paid: "LUNAS",
    partial: "SEBAGIAN (BELUM LUNAS)",
    unpaid: "BELUM BAYAR",
  };

  const paymentStatusLabel =
    paymentStatusIndo[order.payment_status] ||
    order.payment_status?.toUpperCase() ||
    "BELUM BAYAR";

  const headerLines = [`*${laundryName}*`];

  if (laundryAddress) headerLines.push(laundryAddress);
  if (laundryPhone) headerLines.push(`Telp/WA: ${laundryPhone}`);

  // INFORMASI ORDER
  const metaRows: [string, string][] = [
    ["No. Order", safePlainText(order.order_number)],
    ["Tanggal", safePlainText(order.order_date)],
    ["Pelanggan", safePlainText(order.customer_name || "Pelanggan umum")],
  ];

  if (order.customer_phone) {
    metaRows.push(["No. HP", safePlainText(order.customer_phone)]);
  }

  if (order.estimated_completion) {
    metaRows.push(["Estimasi", safePlainText(order.estimated_completion)]);
  }

  // PEMBAYARAN ORDER
  const paymentRows: [string, string][] = [
    ["Status Bayar Order", paymentStatusLabel],
    ["Sudah Dibayar", money(order.paid)],
    [
      "Sisa Tagihan Order",
      order.remaining > 0 ? money(order.remaining) : "LUNAS",
    ],
  ];

  // INFORMASI TRANSFER BANK
  const bankLines: string[] = [];

  if (order.remaining > 0 && bankName && bankNumber) {
    bankLines.push(
      "",
      "*PEMBAYARAN TRANSFER:*",
      formatAlignedRows([
        ["Bank", bankName],
        ["No. Rek", bankNumber],
        ["A.n", bankHolder || "-"],
      ]),
    );
  }

  return {
    headerLines,
    metaBlock: formatAlignedRows(metaRows),
    paymentRows,
    bankLines,
  };
}

/**
 * RINCIAN PEMBAYARAN PAKET MEMBER
 */
function buildPackagePaymentLines(order: OrderWithDetails): string[] {
  const usages = (order.member_usage_details ?? []) as Array<{
    package_name: string;
    member_no: string;
    quota_kg: number;
    remaining_kg: number;
    order_kg_used: number;
  } & PackagePaymentInfo>;

  const lines: string[] = [];

  for (const usage of usages) {
    const total = Number(usage.package_total ?? 0);
    const paid = Number(usage.package_paid ?? 0);
    const remaining = Number(usage.package_remaining ?? 0);
    const status = usage.package_payment_status ?? "paid";

    lines.push(
      `*${safePlainText(usage.package_name)} (${safePlainText(usage.member_no)})*`,
      formatAlignedRows([
        ["Status Bayar Paket", packagePaymentLabel(status)],
        ["Harga Paket", money(total)],
        ["Sudah Dibayar", money(paid)],
        [
          "Sisa Tagihan Paket",
          remaining > 0 ? money(remaining) : "LUNAS",
        ],
        ...(usage.package_order_number
          ? [
              [
                "No. Order Paket",
                safePlainText(usage.package_order_number),
              ] as [string, string],
            ]
          : []),
      ]),
    );
  }

  return lines;
}

/**
 * MEMBUAT INVOICE
 */
export class InvoiceService {
  static build(
    order: OrderWithDetails,
    settingsMap?: Record<string, string>,
  ): string {
    if (isMemberOrder(order)) {
      return InvoiceService.buildMemberInvoice(order, settingsMap);
    }

    return InvoiceService.buildRegularInvoice(order, settingsMap);
  }

  /**
   * INVOICE MEMBER / LANGGANAN
   */
  static buildMemberInvoice(
    order: OrderWithDetails,
    settingsMap?: Record<string, string>,
  ): string {
    const {
      headerLines,
      metaBlock,
      paymentRows,
      bankLines,
    } = buildCommonInvoiceParts(order, settingsMap);

    // RINCIAN ITEM
    const itemLines = order.items.map((item, idx) => {
      let tag = "";

      if (item.paid_by_subscription_id) {
        tag = " [Pakai Kuota Member]";
      } else if (item.item_type === "package") {
        tag = " [Paket Member]";
      }

      const name = safePlainText(item.service_name);
      const unit = safePlainText(item.unit);

      return (
        `*${idx + 1}) ${name}*${tag}\n` +
        `${item.quantity} ${unit} x ${money(item.price)} = *${money(item.subtotal)}*`
      );
    });

    // RINCIAN PENGGUNAAN PAKET MEMBER
    const usageLines: string[] = [];

    if (order.member_usage_details?.length) {
      for (const usage of order.member_usage_details) {
        usageLines.push(
          `*${safePlainText(usage.package_name)}* (${safePlainText(usage.member_no)})\n` +
          `Terpakai: *${usage.order_kg_used} kg* | ` +
          `*Sisa Paket: ${usage.remaining_kg} kg* (dari ${usage.quota_kg} kg)`,
        );
      }
    } else if (order.created_subscription) {
      usageLines.push(
        `*Paket Baru:* ${safePlainText(order.created_subscription.package_name)} ` +
        `(${safePlainText(order.created_subscription.member_no)})`,
      );
    }

    // PEMBAYARAN PAKET MEMBER
    const packagePaymentLines = buildPackagePaymentLines(order);

    // RINCIAN PEMBAYARAN ORDER
    const orderPaymentRows: [string, string][] = [];

    if (order.member_discount > 0) {
      orderPaymentRows.push([
        "Diskon Member",
        `- ${money(order.member_discount)}`,
      ]);
    }

    if (order.discount > 0) {
      orderPaymentRows.push([
        "Diskon",
        `- ${money(order.discount)}`,
      ]);
    }

    orderPaymentRows.push(
      ["TOTAL", money(order.total)],
      ...paymentRows,
    );

    // SUSUN INVOICE
    const lines: string[] = [
      ...headerLines,
      DIVIDER,
      "*INFORMASI ORDER:*",
      metaBlock,
      DIVIDER,
      "*RINCIAN ITEM:*",
      ...itemLines,
    ];

    // TAMBAHKAN RINCIAN PAKET
    if (usageLines.length > 0) {
      lines.push(
        DIVIDER,
        "*RINCIAN PAKET MEMBER:*",
        ...usageLines,
      );
    }

    // TAMBAHKAN STATUS PEMBAYARAN PAKET
    if (packagePaymentLines.length > 0) {
      lines.push(
        DIVIDER,
        "*STATUS PEMBAYARAN PAKET MEMBER:*",
        ...packagePaymentLines,
      );
    }

    // PEMBAYARAN ORDER
    lines.push(
      DIVIDER,
      "*RINCIAN PEMBAYARAN ORDER:*",
      formatAlignedRows(orderPaymentRows),
      ...bankLines,
    );

    // CATATAN
    if (order.notes) {
      lines.push(`*Catatan:* ${safePlainText(order.notes)}`);
    }

    return lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /**
   * INVOICE REGULER
   */
  static buildRegularInvoice(
    order: OrderWithDetails,
    settingsMap?: Record<string, string>,
  ): string {
    const {
      headerLines,
      metaBlock,
      paymentRows,
      bankLines,
    } = buildCommonInvoiceParts(order, settingsMap);

    // RINCIAN ITEM
    const itemLines = order.items.map((item, idx) => {
      const name = safePlainText(item.service_name);
      const unit = safePlainText(item.unit);

      return (
        `*${idx + 1}) ${name}*\n` +
        `${item.quantity} ${unit} x ${money(item.price)} = *${money(item.subtotal)}*`
      );
    });

    // RINCIAN PEMBAYARAN
    const orderPaymentRows: [string, string][] = [];

    if (order.discount > 0) {
      orderPaymentRows.push([
        "Diskon",
        `- ${money(order.discount)}`,
      ]);
    }

    orderPaymentRows.push(
      ["TOTAL", money(order.total)],
      ...paymentRows,
    );

    // SUSUN INVOICE
    const lines: string[] = [
      ...headerLines,
      DIVIDER,
      "*INFORMASI ORDER:*",
      metaBlock,
      DIVIDER,
      "*RINCIAN ITEM:*",
      ...itemLines,
      DIVIDER,
      "*RINCIAN PEMBAYARAN:*",
      formatAlignedRows(orderPaymentRows),
      ...bankLines,
    ];

    // CATATAN
    if (order.notes) {
      lines.push(`*Catatan:* ${safePlainText(order.notes)}`);
    }

    return lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /**
   * KIRIM INVOICE MELALUI WHATSAPP
   */
  static async send(order: OrderWithDetails): Promise<boolean> {
    if (!order.customer_phone) {
      throw new Error("Nomor WhatsApp pelanggan tidak tersedia");
    }

    const settings = await getAllSettings();
    const settingsMap: Record<string, string> = {};

    settings.forEach((setting) => {
      if (setting.value != null) {
        settingsMap[setting.key] = setting.value;
      }
    });

    const text = InvoiceService.build(order, settingsMap);

    return WhatsAppService.open(order.customer_phone, text, {
      orderId: order.id,
      customerId: order.customer_id ?? null,
      messageType: "invoice",
    });
  }
}
