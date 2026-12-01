import { getAllSettings } from "../repositories/settings.repository";
import type { OrderWithDetails } from "../types/database";
import { WhatsAppService } from "./whatsapp.service";

const DIVIDER = "--------------------";
const ZERO_WIDTH_SPACE = "\u200B";

function money(amount: number): string {
  return "Rp " + (amount || 0).toLocaleString("id-ID");
}

/**
 * Hindari pemicu formatting otomatis WhatsApp (*bold*, _italic_, ~strike~, `code`, > quote, list)
 * di dalam teks dinamis input user tanpa mengubah tampilannya saat dibaca.
 */
function safePlainText(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/[*_~`]/g, (ch) => `${ch}${ZERO_WIDTH_SPACE}`)
    .replace(/^([*\-+>]|\d+\.)(\s)/gm, `$1${ZERO_WIDTH_SPACE}$2`)
    .trim();
}

/**
 * Ratakan pasangan label: nilai dengan titik dua sejajar (monospace WhatsApp ```...```).
 */
function formatAlignedRows(rows: [string, string][]): string {
  const maxLabelLen = rows.reduce((max, [label]) => Math.max(max, label.length), 0);
  const body = rows
    .map(([label, value]) => `${label.padEnd(maxLabelLen)} : ${value}`)
    .join("\n");
  return `\`\`\`\n${body}\n\`\`\``;
}

function isMemberOrder(order: OrderWithDetails): boolean {
  return (
    (order.member_usage_details?.length ?? 0) > 0 ||
    Boolean(order.created_subscription) ||
    order.items.some(
      (item) => Boolean(item.paid_by_subscription_id) || item.item_type === "package",
    )
  );
}

function buildCommonInvoiceParts(
  order: OrderWithDetails,
  settingsMap?: Record<string, string>,
) {
  const laundryName = safePlainText(
    settingsMap?.laundry_name || settingsMap?.business_name || "Laundrify",
  ).toUpperCase();
  const laundryPhone = safePlainText(
    settingsMap?.laundry_phone || settingsMap?.business_phone || "",
  );
  const laundryAddress = safePlainText(settingsMap?.laundry_address || "");
  const bankName = safePlainText(settingsMap?.bank_name || "");
  const bankNumber = safePlainText(settingsMap?.bank_account_number || "");
  const bankHolder = safePlainText(settingsMap?.bank_account_holder || "");
  const footer = safePlainText(
    settingsMap?.invoice_footer || "Terima kasih sudah mencuci di tempat kami.",
  );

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

  const paymentRows: [string, string][] = [
    ["Status Bayar", paymentStatusLabel],
  ];
  if (order.paid > 0) {
    paymentRows.push(["Sudah Dibayar", money(order.paid)]);
  }
  if (order.remaining > 0) {
    paymentRows.push(["Sisa Tagihan", money(order.remaining)]);
  }

  const bankLines: string[] = [];
  if (order.remaining > 0 && bankName && bankNumber) {
    bankLines.push(
      "",
      "*Pembayaran Transfer:*",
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
    footer,
  };
}

export class InvoiceService {
  /**
   * Format teks invoice WhatsApp rata kiri dengan titik dua sejajar (monospace)
   * dan penekanan bold pada bagian penting, memisahkan member dan reguler.
   */
  static build(order: OrderWithDetails, settingsMap?: Record<string, string>): string {
    if (isMemberOrder(order)) {
      return InvoiceService.buildMemberInvoice(order, settingsMap);
    }
    return InvoiceService.buildRegularInvoice(order, settingsMap);
  }

  static buildMemberInvoice(
    order: OrderWithDetails,
    settingsMap?: Record<string, string>,
  ): string {
    const { headerLines, metaBlock, paymentRows, bankLines, footer } =
      buildCommonInvoiceParts(order, settingsMap);

    const itemLines = order.items.map((item, idx) => {
      let tag = "";
      if (item.paid_by_subscription_id) {
        tag = " [Pakai Kuota Member]";
      } else if (item.item_type === "package") {
        tag = " [Paket Member]";
      }
      const name = safePlainText(item.service_name);
      const unit = safePlainText(item.unit);
      return `*${idx + 1}) ${name}*${tag}\n${item.quantity} ${unit} x ${money(item.price)} = *${money(item.subtotal)}*`;
    });

    const usageLines: string[] = [];
    if (order.member_usage_details && order.member_usage_details.length > 0) {
      for (const u of order.member_usage_details) {
        usageLines.push(
          `*${safePlainText(u.package_name)}* (${safePlainText(u.member_no)})\nTerpakai: *${u.order_kg_used} kg* | *Sisa Paket: ${u.remaining_kg} kg* (dari ${u.quota_kg} kg)`,
        );
      }
    } else if (order.created_subscription) {
      usageLines.push(
        `*Paket Baru:* ${safePlainText(order.created_subscription.package_name)} (${safePlainText(order.created_subscription.member_no)})`,
      );
    }

    const summaryRows: [string, string][] = [];
    if (order.member_discount > 0) {
      summaryRows.push(["Diskon Member", `-${money(order.member_discount)}`]);
    }
    if (order.discount > 0) {
      summaryRows.push(["Diskon", `-${money(order.discount)}`]);
    }
    summaryRows.push(["TOTAL", money(order.total)], ...paymentRows);

    const lines: string[] = [
      ...headerLines,
      DIVIDER,
      "*INVOICE MEMBER / LANGGANAN*",
      metaBlock,
      DIVIDER,
      "*RINCIAN ITEM:*",
      ...itemLines,
    ];

    if (usageLines.length > 0) {
      lines.push(DIVIDER, "*RINCIAN PAKET MEMBER:*", ...usageLines);
    }

    lines.push(
      DIVIDER,
      "*RINGKASAN PEMBAYARAN:*",
      formatAlignedRows(summaryRows),
      ...bankLines,
    );

    if (order.notes) {
      lines.push(`*Catatan:* ${safePlainText(order.notes)}`);
    }

    lines.push(DIVIDER, footer);

    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  static buildRegularInvoice(
    order: OrderWithDetails,
    settingsMap?: Record<string, string>,
  ): string {
    const { headerLines, metaBlock, paymentRows, bankLines, footer } =
      buildCommonInvoiceParts(order, settingsMap);

    const itemLines = order.items.map((item, idx) => {
      const name = safePlainText(item.service_name);
      const unit = safePlainText(item.unit);
      return `*${idx + 1}) ${name}*\n${item.quantity} ${unit} x ${money(item.price)} = *${money(item.subtotal)}*`;
    });

    const summaryRows: [string, string][] = [
      ["Subtotal", money(order.subtotal)],
    ];
    if (order.discount > 0) {
      summaryRows.push(["Diskon", `-${money(order.discount)}`]);
    }
    summaryRows.push(["TOTAL", money(order.total)], ...paymentRows);

    const lines: string[] = [
      ...headerLines,
      DIVIDER,
      "*INVOICE PESANAN REGULER*",
      metaBlock,
      DIVIDER,
      "*RINCIAN ITEM:*",
      ...itemLines,
      DIVIDER,
      "*RINGKASAN PEMBAYARAN:*",
      formatAlignedRows(summaryRows),
      ...bankLines,
    ];

    if (order.notes) {
      lines.push(`*Catatan:* ${safePlainText(order.notes)}`);
    }

    lines.push(DIVIDER, footer);

    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /**
   * Buka WhatsApp dengan invoice yang sudah diformat
   */
  static async send(order: OrderWithDetails): Promise<boolean> {
    if (!order.customer_phone) {
      throw new Error("Nomor WhatsApp pelanggan tidak tersedia");
    }

    const settings = await getAllSettings();
    const settingsMap: Record<string, string> = {};
    settings.forEach((s) => {
      if (s.value != null) {
        settingsMap[s.key] = s.value;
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
