
import * as FileSystem from "expo-file-system";
import * as Print from "expo-print";
import { Image } from "react-native";

import { getDatabase } from "../database";
import { getAllSettings } from "../repositories/settings.repository";

import type {
  MemberSubscriptionWithBalance,
  MemberUsage,
  OrderWithDetails,
} from "../types/database";

// ============================================================
// 1. HELPER
// ============================================================

function escapeHTML(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) return "";

  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function rupiah(amount: number): string {
  return "Rp " + (amount || 0).toLocaleString("id-ID");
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
  if (status === "partial") return "SEBAGIAN";
  return "BELUM LUNAS";
}

export type ThermalPaperWidth = 58 | 88;

export interface PrintLabelOptions {
  labelsPerSheet?: number;
  paperWidth?: ThermalPaperWidth;
  paperWidthMm?: ThermalPaperWidth;
  autoPaperSize?: boolean;
  showLogo?: boolean;
  logoUri?: string | null;
  logoDataUri?: string | null;
  layout?: string;
}

// ============================================================
// 2. LOGO HANDLER
// ============================================================

let cachedLogoDataUri: string | null = null;

/**
 * Mengambil logo dari assets dan mengubahnya menjadi Base64.
 *
 * Base64 digunakan supaya HTML Print tidak bergantung
 * pada URI asset lokal ketika aplikasi sudah di-build.
 */
async function getLogoDataUri(): Promise<string | null> {
  if (cachedLogoDataUri) {
    return cachedLogoDataUri;
  }

  try {
    const asset = Image.resolveAssetSource(
      require("@/assets/images/logo-remake.png"),
    );

    if (!asset?.uri) {
      console.warn("[PRINT] URI logo tidak ditemukan");
      return null;
    }

    let localUri = asset.uri;

    // Jika asset sudah berupa Base64
    if (localUri.startsWith("data:image/")) {
      cachedLogoDataUri = localUri;
      return cachedLogoDataUri;
    }

    // Jika asset berupa URL remote
    if (
      localUri.startsWith("http://") ||
      localUri.startsWith("https://")
    ) {
      if (!FileSystem.cacheDirectory) {
        console.warn("[PRINT] Cache directory tidak tersedia");
        return null;
      }

      const target =
        `${FileSystem.cacheDirectory}logo-remake-print.png`;

      const downloaded = await FileSystem.downloadAsync(
        localUri,
        target,
      );

      localUri = downloaded.uri;
    }

    // Validasi keberadaan file
    const fileInfo = await FileSystem.getInfoAsync(localUri);

    if (!fileInfo.exists) {
      console.warn("[PRINT] File logo tidak ditemukan:", localUri);
      return null;
    }

    // Konversi gambar ke Base64
    const base64 = await FileSystem.readAsStringAsync(
      localUri,
      {
        encoding: FileSystem.EncodingType.Base64,
      },
    );

    if (!base64) {
      console.warn("[PRINT] Base64 logo kosong");
      return null;
    }

    cachedLogoDataUri = `data:image/png;base64,${base64}`;

    console.log("[PRINT] Logo berhasil dikonversi ke Base64");

    return cachedLogoDataUri;
  } catch (error) {
    console.error("[PRINT] Gagal memproses logo:", error);
    return null;
  }
}

function resolveThermalWidth(
  options?: PrintLabelOptions,
  settingsMap?: Record<string, string>,
): ThermalPaperWidth {
  const raw = Number(
    options?.paperWidthMm ??
      options?.paperWidth ??
      settingsMap?.paper_width ??
      settingsMap?.printer_paper_width ??
      settingsMap?.thermal_paper_width ??
      58,
  );

  return raw === 88 ? 88 : 58;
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

// ============================================================
// 3. PRINT SERVICE
// ============================================================

export class PrintService {
  // ==========================================================
  // RECEIPT HTML
  // ==========================================================

  static generateReceiptHTML(
    order: OrderWithDetails,
    settingsMap?: Record<string, string>,
  ): string {
    if (isMemberOrder(order)) {
      return PrintService.generateMemberReceiptHTML(
        order,
        settingsMap,
      );
    }

    return PrintService.generateRegularReceiptHTML(
      order,
      settingsMap,
    );
  }

  // ==========================================================
  // MEMBER RECEIPT
  // ==========================================================

  static generateMemberReceiptHTML(
    order: OrderWithDetails,
    settingsMap?: Record<string, string>,
  ): string {
    const laundryName =
      settingsMap?.laundry_name ||
      settingsMap?.business_name ||
      "LAUNDRIFY";

    const laundryPhone =
      settingsMap?.laundry_phone ||
      settingsMap?.business_phone ||
      "";

    const laundryAddress =
      settingsMap?.laundry_address || "";

    const footer =
      settingsMap?.invoice_footer ||
      "Terima kasih atas kepercayaan Anda.\nSimpan struk ini saat pengambilan.";

    const paperWidth = resolveThermalWidth(
      undefined,
      settingsMap,
    );

    const bodyWidth =
      paperWidth === 88 ? "84mm" : "54mm";

    const itemsHTML = order.items
      .map(
        (item) => `
          <div style="margin-bottom: 6px;">
            <div style="
              display: flex;
              justify-content: space-between;
              font-weight: bold;
            ">
              <span>${escapeHTML(item.service_name)}</span>
              <span>${rupiah(item.subtotal)}</span>
            </div>

            <div style="
              display: flex;
              justify-content: space-between;
              font-size: 10px;
              color: #555;
            ">
              <span>
                ${item.quantity} ${escapeHTML(item.unit)}
                × ${rupiah(item.price)}
              </span>

              ${
                item.paid_by_subscription_id
                  ? `<span style="color:#2563eb;font-weight:bold;">[Kuota Member]</span>`
                  : item.item_type === "package"
                    ? `<span style="color:#059669;font-weight:bold;">[Paket Baru]</span>`
                    : ""
              }
            </div>
          </div>
        `,
      )
      .join("");

    const packageUsageHTML =
      order.member_usage_details &&
      order.member_usage_details.length > 0
        ? order.member_usage_details
            .map((u) => {
              const payment =
                u as typeof u & PackagePaymentInfo;

              const hasRemaining =
                Number(payment.package_remaining ?? 0) > 0 ||
                payment.package_payment_status === "partial" ||
                payment.package_payment_status === "unpaid";

              return `
                <div style="
                  margin: 4px 0;
                  padding: 4px 6px;
                  border: 1px dashed #2563eb;
                ">
                  <div style="
                    color: #2563eb;
                    font-weight: bold;
                  ">
                    ${escapeHTML(u.package_name)}
                    (${escapeHTML(u.member_no)})
                  </div>

                  <div class="row">
                    <span>Terpakai:</span>
                    <b>${u.order_kg_used} kg</b>
                  </div>

                  <div class="row">
                    <span>Sisa Paket:</span>
                    <b>${u.remaining_kg} kg / ${u.quota_kg} kg</b>
                  </div>

                  ${
                    hasRemaining
                      ? `
                        <div style="
                          border-top: 1px dashed #93c5fd;
                          margin-top: 5px;
                          padding-top: 4px;
                          font-size: 10px;
                        ">
                          <div class="row">
                            <span>Status Bayar Paket:</span>
                            <b>${packagePaymentLabel(payment.package_payment_status)}</b>
                          </div>

                          <div class="row">
                            <span>Harga Paket:</span>
                            <b>${rupiah(Number(payment.package_total ?? 0))}</b>
                          </div>

                          <div class="row">
                            <span>Sudah Dibayar:</span>
                            <b>${rupiah(Number(payment.package_paid ?? 0))}</b>
                          </div>

                          <div class="row" style="color:#dc2626;">
                            <span>Sisa Tagihan Paket:</span>
                            <b>${rupiah(Number(payment.package_remaining ?? 0))}</b>
                          </div>

                          ${
                            payment.package_order_number
                              ? `<div style="font-size:9px;color:#555;">
                                  Order Paket: ${escapeHTML(payment.package_order_number)}
                                </div>`
                              : ""
                          }
                        </div>
                      `
                      : `
                        <div style="
                          font-size: 10px;
                          color: #15803d;
                          margin-top: 3px;
                        ">
                          <b>Pembayaran Paket: LUNAS</b>
                        </div>
                      `
                  }
                </div>
              `;
            })
            .join("")
        : order.created_subscription
          ? `
              <div style="
                margin: 4px 0;
                padding: 4px 6px;
                border: 1px dashed #059669;
              ">
                <div style="
                  font-weight: bold;
                  color: #059669;
                ">
                  Paket Baru:
                  ${escapeHTML(order.created_subscription.package_name)}
                </div>

                <div style="font-size:10px;">
                  No. Member:
                  ${escapeHTML(order.created_subscription.member_no)}
                </div>
              </div>
            `
          : "";

    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8"/>
        <meta name="viewport" content="width=device-width, initial-scale=1"/>

        <style>
          * {
            box-sizing: border-box;
          }

          @page {
            size: ${paperWidth}mm auto;
            margin: 0;
          }

          body {
            font-family: 'Courier New', Courier, monospace;
            width: ${bodyWidth};
            margin: 0 auto;
            padding: 8px;
            color: #111;
            font-size: ${paperWidth === 88 ? "12px" : "11px"};
            line-height: 1.4;
          }

          .center {
            text-align: center;
          }

          .brand {
            font-size: ${paperWidth === 88 ? "18px" : "15px"};
            font-weight: 900;
            letter-spacing: 1px;
          }

          .badge {
            display: inline-block;
            margin-top: 4px;
            padding: 2px 6px;
            border: 1px solid #111;
            font-size: 10px;
            font-weight: bold;
          }

          .info {
            font-size: 10px;
            color: #444;
            margin-top: 3px;
          }

          .divider {
            border-top: 1px dashed #222;
            margin: 8px 0;
          }

          .row {
            display: flex;
            justify-content: space-between;
            gap: 8px;
            margin: 4px 0;
          }

          .bold {
            font-weight: bold;
          }

          .total-row {
            font-size: ${paperWidth === 88 ? "15px" : "13px"};
            font-weight: 900;
            margin: 8px 0;
          }

          .footer {
            text-align: center;
            font-size: 10px;
            color: #555;
            margin-top: 14px;
          }
        </style>
      </head>

      <body>
        <div class="center">
          <div class="brand">
            ${escapeHTML(laundryName.toUpperCase())}
          </div>

          <div class="badge">STRUK MEMBER</div>

          ${
            laundryAddress
              ? `<div class="info">${escapeHTML(laundryAddress)}</div>`
              : ""
          }

          ${
            laundryPhone
              ? `<div class="info">Telp: ${escapeHTML(laundryPhone)}</div>`
              : ""
          }
        </div>

        <div class="divider"></div>

        <div class="row">
          <span>No. Order:</span>
          <b>${escapeHTML(order.order_number)}</b>
        </div>

        <div class="row">
          <span>Tanggal:</span>
          <span>${escapeHTML(order.order_date)}</span>
        </div>

        <div class="row">
          <span>Pelanggan:</span>
          <b>${escapeHTML(order.customer_name || "Pelanggan umum")}</b>
        </div>

        ${
          order.customer_phone
            ? `
              <div class="row">
                <span>No. HP:</span>
                <span>${escapeHTML(order.customer_phone)}</span>
              </div>
            `
            : ""
        }

        ${
          order.estimated_completion
            ? `
              <div class="row">
                <span>Estimasi:</span>
                <span>${escapeHTML(order.estimated_completion)}</span>
              </div>
            `
            : ""
        }

        <div class="divider"></div>

        ${itemsHTML}

        ${
          packageUsageHTML
            ? `
              <div class="divider"></div>
              <div class="bold" style="margin-bottom:4px;">
                RINCIAN PAKET MEMBER
              </div>
              ${packageUsageHTML}
            `
            : ""
        }

        <div class="divider"></div>

        <div class="row total-row">
          <span>TOTAL:</span>
          <span>${rupiah(order.total)}</span>
        </div>

        <div class="row">
          <span>Sudah Dibayar:</span>
          <b>${rupiah(order.paid)}</b>
        </div>

        <div class="row">
          <span>Sisa Tagihan:</span>
          <b style="color:${order.remaining > 0 ? "#dc2626" : "#16a34a"}">
            ${order.remaining > 0 ? rupiah(order.remaining) : "LUNAS"}
          </b>
        </div>

        ${
          order.notes
            ? `
              <div class="divider"></div>
              <div><b>Catatan:</b> ${escapeHTML(order.notes)}</div>
            `
            : ""
        }

        <div class="divider"></div>

        <div class="footer">
          ${escapeHTML(footer).replace(/\n/g, "<br/>")}
        </div>
      </body>
      </html>
    `;
  }

  // ==========================================================
  // REGULAR RECEIPT
  // ==========================================================

  static generateRegularReceiptHTML(
    order: OrderWithDetails,
    settingsMap?: Record<string, string>,
  ): string {
    const laundryName =
      settingsMap?.laundry_name ||
      settingsMap?.business_name ||
      "LAUNDRIFy";

    const laundryPhone =
      settingsMap?.laundry_phone ||
      settingsMap?.business_phone ||
      "";

    const laundryAddress =
      settingsMap?.laundry_address || "";

    const footer =
      settingsMap?.invoice_footer ||
      "Terima kasih atas kepercayaan Anda.\nSimpan struk ini saat pengambilan.";

    const paperWidth = resolveThermalWidth(
      undefined,
      settingsMap,
    );

    const bodyWidth =
      paperWidth === 88 ? "84mm" : "54mm";

    const itemsHTML = order.items
      .map(
        (item) => `
          <div style="margin-bottom:6px;">
            <div style="
              display:flex;
              justify-content:space-between;
              font-weight:bold;
            ">
              <span>${escapeHTML(item.service_name)}</span>
              <span>${rupiah(item.subtotal)}</span>
            </div>

            <div style="
              display:flex;
              justify-content:space-between;
              font-size:10px;
              color:#555;
            ">
              <span>
                ${item.quantity} ${escapeHTML(item.unit)}
                × ${rupiah(item.price)}
              </span>
            </div>
          </div>
        `,
      )
      .join("");

    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8"/>
        <meta name="viewport" content="width=device-width, initial-scale=1"/>

        <style>
          * {
            box-sizing: border-box;
          }

          @page {
            size: ${paperWidth}mm auto;
            margin: 0;
          }

          body {
            font-family: 'Courier New', Courier, monospace;
            width: ${bodyWidth};
            margin: 0 auto;
            padding: 8px;
            color: #111;
            font-size: ${paperWidth === 88 ? "12px" : "11px"};
            line-height: 1.4;
          }

          .center {
            text-align: center;
          }

          .brand {
            font-size: ${paperWidth === 88 ? "18px" : "15px"};
            font-weight: 900;
            letter-spacing: 1px;
          }

          .badge {
            display: inline-block;
            margin-top: 4px;
            padding: 2px 6px;
            border: 1px solid #111;
            font-size: 10px;
            font-weight: bold;
          }

          .info {
            font-size: 10px;
            color: #444;
            margin-top: 3px;
          }

          .divider {
            border-top: 1px dashed #222;
            margin: 8px 0;
          }

          .row {
            display: flex;
            justify-content: space-between;
            gap: 8px;
            margin: 4px 0;
          }

          .total-row {
            font-size: ${paperWidth === 88 ? "15px" : "13px"};
            font-weight: 900;
            margin: 8px 0;
          }

          .footer {
            text-align: center;
            font-size: 10px;
            color: #555;
            margin-top: 14px;
          }
        </style>
      </head>

      <body>
        <div class="center">
          <div class="brand">
            ${escapeHTML(laundryName.toUpperCase())}
          </div>

          <div class="badge">STRUK REGULER</div>

          ${
            laundryAddress
              ? `<div class="info">${escapeHTML(laundryAddress)}</div>`
              : ""
          }

          ${
            laundryPhone
              ? `<div class="info">Telp: ${escapeHTML(laundryPhone)}</div>`
              : ""
          }
        </div>

        <div class="divider"></div>

        <div class="row">
          <span>No. Order:</span>
          <b>${escapeHTML(order.order_number)}</b>
        </div>

        <div class="row">
          <span>Tanggal:</span>
          <span>${escapeHTML(order.order_date)}</span>
        </div>

        <div class="row">
          <span>Pelanggan:</span>
          <b>${escapeHTML(order.customer_name || "Pelanggan umum")}</b>
        </div>

        ${
          order.customer_phone
            ? `
              <div class="row">
                <span>No. HP:</span>
                <span>${escapeHTML(order.customer_phone)}</span>
              </div>
            `
            : ""
        }

        ${
          order.estimated_completion
            ? `
              <div class="row">
                <span>Estimasi:</span>
                <span>${escapeHTML(order.estimated_completion)}</span>
              </div>
            `
            : ""
        }

        <div class="divider"></div>

        ${itemsHTML}

        <div class="divider"></div>

        <div class="row">
          <span>Subtotal:</span>
          <span>${rupiah(order.subtotal)}</span>
        </div>

        ${
          order.discount > 0
            ? `
              <div class="row">
                <span>Diskon:</span>
                <span>-${rupiah(order.discount)}</span>
              </div>
            `
            : ""
        }

        <div class="divider"></div>

        <div class="row total-row">
          <span>TOTAL:</span>
          <span>${rupiah(order.total)}</span>
        </div>

        <div class="row">
          <span>Sudah Dibayar:</span>
          <b>${rupiah(order.paid)}</b>
        </div>

        <div class="row">
          <span>Sisa Tagihan:</span>
          <b style="color:${order.remaining > 0 ? "#dc2626" : "#16a34a"}">
            ${order.remaining > 0 ? rupiah(order.remaining) : "LUNAS"}
          </b>
        </div>

        ${
          order.notes
            ? `
              <div class="divider"></div>
              <div><b>Catatan:</b> ${escapeHTML(order.notes)}</div>
            `
            : ""
        }

        <div class="divider"></div>

        <div class="footer">
          ${escapeHTML(footer).replace(/\n/g, "<br/>")}
        </div>
      </body>
      </html>
    `;
  }

  // ==========================================================
  // PRINT RECEIPT
  // ==========================================================

  static async printReceipt(
    order: OrderWithDetails,
    options?: { copies?: number },
  ): Promise<void> {
    const settings = await getAllSettings();

    const settingsMap: Record<string, string> = {};

    settings.forEach((s) => {
      if (s.value != null) {
        settingsMap[s.key] = s.value;
      }
    });

    const html = PrintService.generateReceiptHTML(
      order,
      settingsMap,
    );

    await Print.printAsync({ html });

    try {
      const db = await getDatabase();

      await db.runAsync(
        `INSERT INTO print_logs
         (print_type, order_id, copies)
         VALUES ('receipt', ?, ?)`,
        order.id,
        options?.copies ?? 1,
      );
    } catch (error) {
      console.warn(
        "Gagal mencatat print_logs receipt:",
        error,
      );
    }
  }

  // ==========================================================
  // 4. LABEL HTML
  // ==========================================================

  static generateLabelHTML(
    order: OrderWithDetails,
    copies: number,
    settingsMap?: Record<string, string>,
    options?: PrintLabelOptions,
  ): string {
    const laundryName =
      settingsMap?.laundry_name ||
      settingsMap?.business_name ||
      "PREMIUM";

    const laundryTagline =
      settingsMap?.laundry_tagline ||
      "Laundry Service";

    // Hanya gunakan Base64 atau URI yang diberikan secara eksplisit.
    // Jangan mengambil URI mentah dari Image.resolveAssetSource di sini.
    const logoUri =
      options?.showLogo === false
        ? null
        : options?.logoDataUri || options?.logoUri || null;

    const paperWidth = resolveThermalWidth(
      options,
      settingsMap,
    );

    const is58mm = paperWidth === 58;

    const printableWidth =
      is58mm ? "54mm" : "84mm";

    const labelsPerSheet = Math.min(
      3,
      Math.max(
        2,
        Number(options?.labelsPerSheet ?? copies) || 3,
      ),
    );

    const orderDateStr = order.order_date
      ? new Date(order.order_date).toLocaleDateString(
          "id-ID",
          {
            day: "numeric",
            month: "long",
            year: "numeric",
          },
        )
      : "-";

    const itemsSummary =
      order.items
        ?.map(
          (item) =>
            `${item.service_name} (${item.quantity} ${item.unit})`,
        )
        .join(", ") || "-";

    // Base64 langsung ditanam ke HTML.
    const logoHTML = logoUri
      ? `
          <img
            src="${escapeHTML(logoUri)}"
            class="logo-img"
            alt="Logo"
          />
        `
      : "";

    let labelsHTML = "";

    for (let i = 1; i <= labelsPerSheet; i++) {
      labelsHTML += `
        <div class="label-box">

          <div class="label-header">

            <div class="brand-wrap">

              ${logoHTML}

              <div class="brand-text">
                <div class="brand">
                  ${escapeHTML(laundryName.toUpperCase())}
                </div>

                <div class="tagline">
                  ${escapeHTML(laundryTagline)}
                </div>
              </div>

            </div>

          </div>

          <div class="field">
            <span class="field-title">Nama</span>
            <span class="field-colon">:</span>
            <span class="field-value">
              ${escapeHTML(order.customer_name || "")}
            </span>
          </div>

          <div class="field">
            <span class="field-title">Tgl / Bulan</span>
            <span class="field-colon">:</span>
            <span class="field-value">
              ${escapeHTML(orderDateStr)}
            </span>
          </div>

          <div class="field field-last">
            <span class="field-title">Ket / Jumlah</span>
            <span class="field-colon">:</span>
            <span class="field-value">
              ${escapeHTML(itemsSummary)}
            </span>
          </div>

        </div>

        ${
          i < labelsPerSheet
            ? `<div class="cut-line"></div>`
            : ""
        }
      `;
    }

    return `
      <!DOCTYPE html>
      <html>

      <head>
        <meta charset="utf-8"/>

        <meta
          name="viewport"
          content="width=device-width, initial-scale=1"
        />

        <style>
          * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
          }

          @page {
            size: ${paperWidth}mm auto;
            margin: 0;
          }

          html,
          body {
            width: ${printableWidth};
            margin: 0 auto;
            padding: 0;
            background: #fff;
          }

          body {
            font-family: Arial, Helvetica, sans-serif;
            padding: ${is58mm ? "3mm 1mm" : "4mm 2mm"};
            color: #1e3a8a;
          }

          .label-box {
            width: 100%;
            border: 1.5px solid #1e3a8a;
            padding: ${is58mm ? "7px 6px" : "10px 10px"};
            background: #fff;
            border-radius: 0;
          }

          .label-header {
            display: flex;
            justify-content: center;
            align-items: center;
            border-bottom: 1px solid #1e3a8a;
            padding-bottom: ${is58mm ? "6px" : "8px"};
            margin-bottom: ${is58mm ? "7px" : "10px"};
          }

          .brand-wrap {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: ${is58mm ? "6px" : "10px"};
          }

          .logo-img {
            display: block;
            width: ${is58mm ? "32px" : "42px"};
            height: ${is58mm ? "32px" : "42px"};
            object-fit: contain;
            flex-shrink: 0;
          }

          .brand-text {
            text-align: center;
          }

          .brand {
            font-family: Georgia, 'Times New Roman', serif;
            font-size: ${is58mm ? "12px" : "16px"};
            font-weight: 900;
            letter-spacing: 0.5px;
            color: #1e3a8a;
          }

          .tagline {
            font-size: ${is58mm ? "8px" : "10px"};
            font-weight: 600;
            color: #1e3a8a;
            margin-top: 1px;
          }

          .field {
            display: flex;
            align-items: flex-start;
            width: 100%;
            font-size: ${is58mm ? "9px" : "12px"};
            color: #1e3a8a;
            margin-bottom: ${is58mm ? "8px" : "12px"};
            min-height: ${is58mm ? "20px" : "28px"};
          }

          .field-title {
            font-weight: 700;
            width: ${is58mm ? "65px" : "90px"};
            flex-shrink: 0;
          }

          .field-colon {
            width: 8px;
            flex-shrink: 0;
          }

          .field-value {
            flex: 1;
            border-bottom: 1px solid #1e3a8a;
            min-height: ${is58mm ? "20px" : "28px"};
            padding: 0 2px 3px;
            font-weight: 600;
            word-break: break-word;
            line-height: 1.4;
          }

          .field-last {
            margin-bottom: 0;
          }

          .cut-line {
            border-bottom: 1px dashed #999;
            margin: ${is58mm ? "8px 0" : "12px 0"};
          }
        </style>
      </head>

      <body>
        ${labelsHTML}
      </body>

      </html>
    `;
  }

  // ==========================================================
  // PRINT LABEL
  // ==========================================================

  static async printLabel(
    order: OrderWithDetails,
    copies: number,
    options?: PrintLabelOptions,
  ): Promise<void> {
    const validLabelsPerSheet = Math.min(
      3,
      Math.max(
        2,
        Number(options?.labelsPerSheet ?? copies) || 3,
      ),
    );

    const settings = await getAllSettings();

    const settingsMap: Record<string, string> = {};

    settings.forEach((s) => {
      if (s.value != null) {
        settingsMap[s.key] = s.value;
      }
    });

    // ========================================================
    // PENTING: LOAD LOGO SEBELUM GENERATE HTML
    // ========================================================

    const logoDataUri =
      options?.showLogo === false
        ? null
        : options?.logoDataUri ||
          options?.logoUri ||
          (await getLogoDataUri());

    console.log("[PRINT LABEL] Logo tersedia:", !!logoDataUri);

    console.log(
      "[PRINT LABEL] Format Base64:",
      logoDataUri?.startsWith("data:image/") ?? false,
    );

    const html = PrintService.generateLabelHTML(
      order,
      validLabelsPerSheet,
      settingsMap,
      {
        ...options,
        labelsPerSheet: validLabelsPerSheet,
        logoDataUri,
      },
    );

    console.log(
      "[PRINT LABEL] HTML mengandung logo:",
      html.includes("data:image/"),
    );

    await Print.printAsync({
      html,
    });

    // Catat print_logs
    try {
      const db = await getDatabase();

      await db.runAsync(
        `INSERT INTO print_logs
         (print_type, order_id, copies)
         VALUES ('label', ?, ?)`,
        order.id,
        validLabelsPerSheet,
      );
    } catch (error) {
      console.warn(
        "Gagal mencatat print_logs label:",
        error,
      );
    }
  }

  // ==========================================================
  // 5. MEMBER CARD HTML
  // ==========================================================

  static generateMemberCardHTML(
    subscription: MemberSubscriptionWithBalance,
    customer: {
      name: string;
      phone?: string | null;
    },
    usages: MemberUsage[],
    page = 1,
    settingsMap?: Record<string, string>,
  ): string {
    const laundryName =
      settingsMap?.laundry_name ||
      settingsMap?.business_name ||
      "LAUNDRIFy";

    const BOXES_PER_PAGE = 15;

    const startIndex = (page - 1) * BOXES_PER_PAGE;

    const pageUsages = usages.slice(
      startIndex,
      startIndex + BOXES_PER_PAGE,
    );

    const totalPages = Math.max(
      1,
      Math.ceil(usages.length / BOXES_PER_PAGE),
    );

    const startDateStr = subscription.start_date
      ? new Date(
          subscription.start_date,
        ).toLocaleDateString("id-ID", {
          day: "numeric",
          month: "short",
          year: "numeric",
        })
      : "-";

    let boxesHTML = "";

    for (let i = 0; i < BOXES_PER_PAGE; i++) {
      const slotNumber = startIndex + i + 1;

      const usage = pageUsages[i];

      if (usage) {
        const usageDate = usage.used_at
          ? new Date(usage.used_at).toLocaleDateString(
              "id-ID",
              {
                day: "numeric",
                month: "numeric",
                year: "2-digit",
              },
            )
          : "-";

        boxesHTML += `
          <div class="box box-filled">

            <div class="box-num">
              #${slotNumber} ✓
            </div>

            <div class="box-date">
              ${escapeHTML(usageDate)}
            </div>

            <div class="box-kg">
              ${usage.kg_used} KG
            </div>

          </div>
        `;
      } else {
        boxesHTML += `
          <div class="box box-empty">

            <div class="box-num-empty">
              ${slotNumber}
            </div>

            <div class="box-placeholder">
              Tgl: .....<br/>
              .. KG
            </div>

          </div>
        `;
      }
    }

    return `
      <!DOCTYPE html>
      <html>

      <head>
        <meta charset="utf-8"/>

        <meta
          name="viewport"
          content="width=device-width, initial-scale=1"
        />

        <style>
          * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
          }

          body {
            font-family: Arial, sans-serif;
            background: #fff;
            padding: 10px;
          }

          .card-container {
            width: 320px;
            margin: 0 auto;
            border: 2px solid #1e3a8a;
            border-radius: 8px;
            padding: 12px;
            background: #f8fafc;
            color: #0f172a;
          }

          .card-header {
            text-align: center;
            border-bottom: 2px solid #1e3a8a;
            padding-bottom: 8px;
            margin-bottom: 10px;
          }

          .brand {
            font-size: 15px;
            font-weight: 900;
            color: #1e3a8a;
            letter-spacing: 1px;
          }

          .card-title {
            font-size: 11px;
            font-weight: bold;
            color: #475569;
            margin-top: 2px;
          }

          .info-table {
            width: 100%;
            font-size: 11px;
            margin-bottom: 10px;
            border-collapse: collapse;
          }

          .info-table td {
            padding: 2px 4px;
            vertical-align: top;
          }

          .label {
            color: #64748b;
            width: 85px;
            font-weight: 600;
          }

          .value {
            font-weight: bold;
            color: #0f172a;
          }

          .quota-banner {
            background: #e0f2fe;
            border: 1px solid #7dd3fc;
            border-radius: 4px;
            padding: 6px;
            text-align: center;
            margin-bottom: 10px;
            font-size: 11px;
            font-weight: bold;
            color: #0369a1;
          }

          .grid-container {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 6px;
            margin-bottom: 10px;
          }

          .box {
            border-radius: 5px;
            height: 60px;
            padding: 4px;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            text-align: center;
          }

          .box-filled {
            border: 1.5px solid #2563eb;
            background: #eff6ff;
          }

          .box-num {
            font-size: 8px;
            font-weight: bold;
            color: #1d4ed8;
          }

          .box-date {
            font-size: 9px;
            color: #334155;
            font-weight: 600;
          }

          .box-kg {
            font-size: 12px;
            font-weight: 900;
            color: #1e3a8a;
          }

          .box-empty {
            border: 1.5px dashed #94a3b8;
            background: #fff;
          }

          .box-num-empty {
            font-size: 9px;
            color: #94a3b8;
            font-weight: bold;
          }

          .box-placeholder {
            font-size: 9px;
            color: #94a3b8;
            line-height: 1.3;
          }

          .card-footer {
            text-align: center;
            font-size: 9px;
            color: #64748b;
            border-top: 1px dashed #cbd5e1;
            padding-top: 6px;
          }
        </style>
      </head>

      <body>

        <div class="card-container">

          <div class="card-header">
            <div class="brand">
              ${escapeHTML(laundryName.toUpperCase())}
            </div>

            <div class="card-title">
              KARTU LANGGANAN MEMBER
            </div>
          </div>

          <table class="info-table">

            <tr>
              <td class="label">No. Member</td>
              <td class="value">
                : ${escapeHTML(subscription.member_no)}
              </td>
            </tr>

            <tr>
              <td class="label">Nama</td>
              <td class="value">
                : ${escapeHTML(customer.name)}
              </td>
            </tr>

            <tr>
              <td class="label">No. HP</td>
              <td class="value">
                : ${escapeHTML(customer.phone || "-")}
              </td>
            </tr>

            <tr>
              <td class="label">Tipe Paket</td>
              <td class="value">
                : ${escapeHTML(
                  subscription.package_name ||
                  subscription.package_type,
                )}
              </td>
            </tr>

            <tr>
              <td class="label">Tgl Berlaku</td>
              <td class="value">
                : ${escapeHTML(startDateStr)}
              </td>
            </tr>

          </table>

          <div class="quota-banner">
            Sisa Kuota:
            ${subscription.remaining_kg} KG /
            ${subscription.quota_kg} KG

            ${
              subscription.status === "used_up"
                ? " (HABIS)"
                : ""
            }
          </div>

          <div class="grid-container">
            ${boxesHTML}
          </div>

          <div class="card-footer">
            Halaman ${page} dari ${Math.max(page, totalPages)}
            · Tunjukkan kartu saat serah cucian
          </div>

        </div>

      </body>
      </html>
    `;
  }

  // ==========================================================
  // PRINT MEMBER CARD
  // ==========================================================

  static async printMemberCard(
    subscriptionId: number,
    page = 1,
  ): Promise<void> {
    const db = await getDatabase();

    const sub =
      await db.getFirstAsync<MemberSubscriptionWithBalance>(
        `
          SELECT *
          FROM v_subscription_balance
          WHERE id = ?
        `,
        subscriptionId,
      );

    if (!sub) {
      throw new Error(
        "Langganan member tidak ditemukan",
      );
    }

    const customer = await db.getFirstAsync<{
      name: string;
      phone: string | null;
    }>(
      `
        SELECT name, phone
        FROM customers
        WHERE id = ?
      `,
      sub.customer_id,
    );

    const usages = await db.getAllAsync<MemberUsage>(
      `
        SELECT *
        FROM member_usages
        WHERE subscription_id = ?
          AND is_void = 0
        ORDER BY used_at ASC, id ASC
      `,
      subscriptionId,
    );

    const settings = await getAllSettings();

    const settingsMap: Record<string, string> = {};

    settings.forEach((s) => {
      if (s.value != null) {
        settingsMap[s.key] = s.value;
      }
    });

    const html = PrintService.generateMemberCardHTML(
      sub,
      customer || { name: "Pelanggan" },
      usages,
      page,
      settingsMap,
    );

    await Print.printAsync({ html });

    try {
      await db.runAsync(
        `
          UPDATE member_subscriptions
          SET card_printed_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `,
        subscriptionId,
      );

      await db.runAsync(
        `
          INSERT INTO print_logs
          (print_type, subscription_id, copies)
          VALUES ('member_card', ?, 1)
        `,
        subscriptionId,
      );
    } catch (error) {
      console.warn(
        "Gagal update status print kartu member:",
        error,
      );
    }
  }
}
