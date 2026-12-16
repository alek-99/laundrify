import type { OrderWithDetails } from "@/types/database";

/**
 * Lebar standar kertas thermal 58mm (font A ESC/POS = 32 karakter per baris).
 */
export const RECEIPT_WIDTH = 32;
export const RECEIPT_WIDTH_88MM = 48;
export const ITEM_NAME_COL_WIDTH = 16;
export const ITEM_QTY_COL_WIDTH = 5;
export const ITEM_SUBTOTAL_COL_WIDTH = 9; // 16 + 1 + 5 + 1 + 9 = 32 karakter

export interface ReceiptItemInput {
  name: string;
  quantity: number;
  unit?: string;
  unitPrice?: number;
  subtotal: number;
  badge?: string;
}

export interface ReceiptPaymentSummary {
  subtotal?: number;
  memberDiscount?: number;
  discount?: number;
  total: number;
  cashPaid?: number;
  change?: number;
  remaining?: number;
  paymentStatusLabel?: string;
}

export interface ReceiptPayload {
  storeName: string;
  storeAddress?: string;
  storePhone?: string;
  title?: string;
  orderNumber?: string;
  dateText?: string;
  cashierName?: string;
  customerName?: string;
  customerPhone?: string;
  estimatedCompletion?: string;
  items: ReceiptItemInput[];
  summary: ReceiptPaymentSummary;
  notes?: string;
  footer?: string;
  /** Opsional: logo PNG/JPG dalam format Base64 (tanpa prefix data:image/...) */
  logoBase64?: string;
  /** Opsional: konten QR Code (mis. URL tracking / nomor order) */
  qrData?: string;
  /** Jumlah baris kosong di akhir struk agar kertas mudah disobek */
  feedLines?: number;
  /** Strategi nama item panjang (>16 karakter): 'wrap' (default) atau 'truncate' */
  longNameMode?: "wrap" | "truncate";
}

export interface ThermalLabelPayload {
  storeName: string;
  storeTagline?: string;
  orderNumber: string;
  dateText?: string;
  customerName: string;
  customerPhone?: string;
  itemsSummary: string;
  paymentStatusText: string;
  notes?: string;
  labelIndex: number; // 1-based, e.g. 1
  totalLabels: number; // e.g. 3
  paperWidth?: 58 | 88;
  feedLines?: number;
}

export interface FormattedReceipt {
  /** Teks bertag ESC/POS siap kirim ke encoder/printer thermal */
  text: string;
  /** Opsional logo base64 untuk dicetak sebelum teks */
  logoBase64?: string;
  /** Opsional raw command ESC/POS (Base64) untuk QR Code */
  qrBase64Command?: string;
}

export interface EscPosEncodeOptions {
  /** Potong kertas otomatis setelah paper feed (default: true) */
  cut?: boolean;
  /** Bunyikan buzzer printer jika didukung hardware (default: false) */
  beep?: boolean;
  /** Tambahkan paper feed default jika input belum memiliki trailing newline (default: true) */
  tailingLine?: boolean;
}

/**
 * Membersihkan karakter yang bisa merusak parser tag `<...>` milik EPToolkit
 * dan melakukan NFKD ASCII-folding sehingga `.length` hasil sanitasi selalu
 * identik dengan jumlah byte ASCII yang dikirim ke printer thermal 58mm/88mm.
 */
export function sanitizeThermalText(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) return "";
  const folded = String(value)
    .replace(/[<>]/g, "")
    .replace(/[×]/g, "x")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[•·]/g, "-")
    .replace(/[✓✔]/g, "v")
    .replace(/\u00a0/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u2044/g, "/");

  let ascii = "";
  for (let i = 0; i < folded.length; i++) {
    const code = folded.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      ascii += " ";
    } else if (code >= 0x20 && code <= 0x7e) {
      ascii += folded[i];
    } else {
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < folded.length) {
        const next = folded.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i++;
        }
      }
      ascii += "?";
    }
  }

  return ascii.replace(/\s+/g, " ").trim();
}

/**
 * Format angka ke format ribuan Rupiah Indonesia, mis. 15000 -> "15.000".
 */
export function formatRupiah(amount: number, withPrefix = false): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  const negative = safe < 0;
  const formatted = Math.abs(safe)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const prefix = withPrefix ? "Rp " : "";
  return `${negative ? "-" : ""}${prefix}${formatted}`;
}

/**
 * Format jumlah qty ringkas agar muat di kolom 5 karakter (mis. "2", "1.5", "12kg").
 */
export function formatCompactQty(quantity: number, unit?: string): string {
  const safeQty = Number.isFinite(quantity) ? quantity : 0;
  const qtyStr = Number.isInteger(safeQty)
    ? String(safeQty)
    : Number(safeQty.toFixed(2)).toString();

  if (!unit) return qtyStr;
  const compact = `${qtyStr}${sanitizeThermalText(unit)}`;
  return compact.length <= ITEM_QTY_COL_WIDTH ? compact : qtyStr;
}

/**
 * Membuat garis pemisah penuh selebar kertas 58mm (32 karakter).
 */
export function divider(char = "-", width = RECEIPT_WIDTH): string {
  return char.repeat(Math.max(1, width));
}

/**
 * Memotong teks secara rapi jika melebihi batas lebar.
 */
export function truncateText(text: string, maxWidth: number): string {
  const clean = sanitizeThermalText(text);
  if (maxWidth <= 0) return "";
  if (clean.length <= maxWidth) return clean;
  if (maxWidth <= 2) return clean.slice(0, maxWidth);
  return `${clean.slice(0, maxWidth - 2)}..`;
}

/**
 * Membungkus (word-wrap) teks panjang agar turun ke baris berikutnya tanpa terpotong di tengah kata.
 * Jika satu kata sendiri lebih panjang dari maxWidth, kata akan dipecah dengan aman.
 */
export function wrapText(text: string, maxWidth: number): string[] {
  const clean = sanitizeThermalText(text);
  if (!clean) return [""];
  if (maxWidth <= 0) return [clean];
  if (clean.length <= maxWidth) return [clean];

  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    if (word.length > maxWidth) {
      if (current) {
        lines.push(current);
        current = "";
      }
      for (let i = 0; i < word.length; i += maxWidth) {
        lines.push(word.slice(i, i + maxWidth));
      }
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }

  if (current) lines.push(current);
  return lines;
}

/**
 * Baris 2 kolom: label rata kiri, nilai rata kanan dan dijamin tidak melebihi `width` karakter.
 */
export function keyValueRow(
  label: string,
  value: string,
  width = RECEIPT_WIDTH,
): string {
  const safeWidth = Math.max(1, Math.floor(Number.isFinite(width) ? width : RECEIPT_WIDTH));
  const safeLabel = sanitizeThermalText(label);
  const safeValue = sanitizeThermalText(value);

  if (safeWidth <= 2) {
    return truncateText(`${safeLabel} ${safeValue}`, safeWidth);
  }
  if (!safeLabel) {
    return truncateText(safeValue, safeWidth).padStart(safeWidth, " ");
  }
  if (!safeValue) {
    return truncateText(safeLabel, safeWidth);
  }

  const minGap = 1;
  if (safeLabel.length + minGap + safeValue.length <= safeWidth) {
    const spaces = safeWidth - safeLabel.length - safeValue.length;
    return `${safeLabel}${" ".repeat(spaces)}${safeValue}`;
  }

  let fittedLabel: string;
  let fittedValue: string;

  if (safeValue.length <= Math.floor((safeWidth - minGap) * 0.6)) {
    // Nilai relatif pendek (mis. nominal rupiah/tanggal): pertahankan nilai penuh, potong label
    fittedValue = safeValue;
    fittedLabel = truncateText(
      safeLabel,
      Math.max(1, safeWidth - fittedValue.length - minGap),
    );
  } else if (safeLabel.length <= Math.floor((safeWidth - minGap) * 0.45)) {
    // Label pendek (mis. "Pelanggan", "No. Order"): pertahankan label penuh, potong nilai
    fittedLabel = safeLabel;
    fittedValue = truncateText(
      safeValue,
      Math.max(1, safeWidth - fittedLabel.length - minGap),
    );
  } else {
    // Keduanya panjang: alokasikan ~40% untuk label dan sisanya untuk nilai
    const maxLabelLen = Math.max(1, Math.floor((safeWidth - minGap) * 0.4));
    fittedLabel = truncateText(safeLabel, maxLabelLen);
    fittedValue = truncateText(
      safeValue,
      Math.max(1, safeWidth - fittedLabel.length - minGap),
    );
  }

  const spaces = Math.max(minGap, safeWidth - fittedLabel.length - fittedValue.length);
  return `${fittedLabel}${" ".repeat(spaces)}${fittedValue}`;
}

/**
 * Header toko rata tengah & tebal (menggunakan tag <C><M> untuk tinggi ganda
 * atau <CB> untuk nama pendek <=16 karakter agar tetap muat di kertas 58mm).
 */
export function formatStoreHeader(
  storeName: string,
  storeAddress?: string,
  storePhone?: string,
): string {
  const cleanName = sanitizeThermalText(storeName).toUpperCase() || "LAUNDRIFY";
  const lines: string[] = [];

  if (cleanName.length <= 16) {
    lines.push(`<CB>${cleanName}</CB>`);
  } else {
    for (const part of wrapText(cleanName, RECEIPT_WIDTH)) {
      lines.push(`<CM>${part}</CM>`);
    }
  }

  if (storeAddress) {
    const cleanAddress = sanitizeThermalText(storeAddress);
    if (cleanAddress) {
      for (const addrLine of wrapText(cleanAddress, RECEIPT_WIDTH)) {
        lines.push(`<C>${addrLine}</C>`);
      }
    }
  }

  if (storePhone) {
    const cleanPhone = sanitizeThermalText(storePhone);
    if (cleanPhone) {
      for (const phoneLine of wrapText(`Telp: ${cleanPhone}`, RECEIPT_WIDTH)) {
        lines.push(`<C>${phoneLine}</C>`);
      }
    }
  }

  return lines.join("\n");
}

/**
 * Baris item 3 kolom: [Nama 16] [Qty 5] [Subtotal 9] = 32 karakter.
 * Nama >16 karakter otomatis di-wrap atau di-truncate tanpa merusak kolom harga kanan.
 */
export function formatItemRow(
  item: ReceiptItemInput,
  mode: "wrap" | "truncate" = "wrap",
): string {
  const safeQty = Number.isFinite(item.quantity) ? item.quantity : 0;
  const qtyText = formatCompactQty(safeQty, item.unit);
  const subtotalText = formatRupiah(item.subtotal);

  // Alokasi dinamis jika angka subtotal > 9 karakter (mis. jutaan dengan titik)
  const subtotalWidth = Math.max(ITEM_SUBTOTAL_COL_WIDTH, subtotalText.length);
  const qtyWidth = Math.max(ITEM_QTY_COL_WIDTH, qtyText.length);
  const availableNameWidth = RECEIPT_WIDTH - qtyWidth - subtotalWidth - 2;

  const outputLines: string[] = [];

  if (availableNameWidth >= 6) {
    const nameWidth = availableNameWidth;
    const nameLines =
      mode === "truncate"
        ? [truncateText(item.name, nameWidth)]
        : wrapText(item.name, nameWidth);

    const firstLine = [
      nameLines[0].padEnd(nameWidth, " "),
      qtyText.padStart(qtyWidth, " "),
      subtotalText.padStart(subtotalWidth, " "),
    ].join(" ");

    outputLines.push(firstLine);

    // Baris lanjutan nama item yang panjang tetap rata kiri tanpa mengganggu kolom kanan
    for (let i = 1; i < nameLines.length; i++) {
      outputLines.push(nameLines[i]);
    }
  } else {
    // Jika kombinasi qty + subtotal sangat panjang, cetak nama penuh di atas lalu qty & subtotal di baris berikutnya
    const nameLines =
      mode === "truncate"
        ? [truncateText(item.name, RECEIPT_WIDTH)]
        : wrapText(item.name, RECEIPT_WIDTH);
    outputLines.push(...nameLines);
    outputLines.push(keyValueRow(qtyText, subtotalText, RECEIPT_WIDTH));
  }

  // Baris keterangan tambahan (harga satuan atau badge kuota member)
  const detailParts: string[] = [];
  if (
    typeof item.unitPrice === "number" &&
    Number.isFinite(item.unitPrice) &&
    item.unitPrice > 0
  ) {
    const qtyDisplay = Number.isInteger(safeQty)
      ? String(safeQty)
      : Number(safeQty.toFixed(2)).toString();
    const unitLabel = item.unit ? ` ${sanitizeThermalText(item.unit)}` : "";
    detailParts.push(
      `${qtyDisplay}${unitLabel} x ${formatRupiah(item.unitPrice)}`,
    );
  }
  if (item.badge) {
    const cleanBadge = sanitizeThermalText(item.badge);
    if (cleanBadge) {
      detailParts.push(`[${cleanBadge}]`);
    }
  }
  if (detailParts.length > 0) {
    for (const subLine of wrapText(detailParts.join(" "), RECEIPT_WIDTH - 2)) {
      outputLines.push(`  ${subLine}`);
    }
  }

  return outputLines.join("\n");
}

/**
 * Ringkasan pembayaran: Subtotal, Diskon, TOTAL (tebal), Tunai/Dibayar, Kembalian/Sisa.
 */
export function formatPaymentSummary(summary: ReceiptPaymentSummary): string {
  const lines: string[] = [];

  if (typeof summary.subtotal === "number") {
    lines.push(keyValueRow("Subtotal", formatRupiah(summary.subtotal)));
  }

  if (summary.memberDiscount && summary.memberDiscount > 0) {
    lines.push(
      keyValueRow("Pot. Member", `-${formatRupiah(summary.memberDiscount)}`),
    );
  }

  if (summary.discount && summary.discount > 0) {
    lines.push(keyValueRow("Diskon", `-${formatRupiah(summary.discount)}`));
  }

  lines.push(divider("-"));
  lines.push(
    `<M>${keyValueRow("TOTAL", formatRupiah(summary.total, true))}</M>`,
  );

  if (typeof summary.cashPaid === "number") {
    lines.push(keyValueRow("Tunai / Bayar", formatRupiah(summary.cashPaid)));
  }

  if (typeof summary.change === "number" && summary.change > 0) {
    lines.push(keyValueRow("Kembalian", formatRupiah(summary.change)));
  } else if (typeof summary.remaining === "number") {
    lines.push(
      keyValueRow(
        "Sisa Tagihan",
        summary.remaining > 0 ? formatRupiah(summary.remaining) : "LUNAS",
      ),
    );
  }

  if (summary.paymentStatusLabel) {
    lines.push(keyValueRow("Status", summary.paymentStatusLabel));
  }

  return lines.join("\n");
}

/**
 * Paper feed di akhir struk agar kertas melewati cutter dan mudah disobek kasir.
 */
export function paperFeed(lines = 3): string {
  const safeLines = Number.isFinite(lines) ? Math.max(0, Math.floor(lines)) : 3;
  return "\n".repeat(safeLines);
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Mengodekan array byte (0..255) ke string Base64 secara murni di TypeScript
 * tanpa bergantung pada Node `Buffer` atau polyfill browser.
 */
function bytesToBase64(bytes: readonly number[]): string {
  let base64 = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] & 0xff;
    const b1 = i + 1 < bytes.length ? bytes[i + 1] & 0xff : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] & 0xff : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;

    base64 += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    base64 += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    base64 += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : "=";
    base64 += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 0x3f] : "=";
  }
  return base64;
}

/**
 * Mendekode string Base64 kembali menjadi array byte (0..255) tanpa Node `Buffer`.
 */
function base64ToBytes(base64: string): number[] {
  const clean = base64.replace(/[^A-Za-z0-9+/=]/g, "");
  if (!clean) return [];

  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[i] ?? "");
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1] ?? "");
    const ch2 = clean[i + 2];
    const ch3 = clean[i + 3];
    const c2 = ch2 && ch2 !== "=" ? BASE64_ALPHABET.indexOf(ch2) : 0;
    const c3 = ch3 && ch3 !== "=" ? BASE64_ALPHABET.indexOf(ch3) : 0;

    if (c0 < 0 || c1 < 0) break;

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    bytes.push((triple >> 16) & 0xff);
    if (ch2 && ch2 !== "=") {
      bytes.push((triple >> 8) & 0xff);
    }
    if (ch3 && ch3 !== "=") {
      bytes.push(triple & 0xff);
    }
  }
  return bytes;
}

/**
 * Mengonversi teks menjadi byte ASCII bersih yang aman untuk halaman karakter printer 58mm.
 */
function encodeAsciiBytes(text: string): number[] {
  const normalized = text
    .replace(/[×]/g, "x")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[•·]/g, "-")
    .replace(/[✓✔]/g, "v")
    .replace(/\u00a0/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u2044/g, "/");

  const out: number[] = [];
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code === 0x09) {
      out.push(0x20);
    } else if (code >= 0x20 && code <= 0x7e) {
      out.push(code);
    } else {
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < normalized.length) {
        const next = normalized.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i++;
        }
      }
      out.push(0x3f); // '?'
    }
  }
  return out;
}

/**
 * Mengonversi string menjadi byte UTF-8 murni (memakai TextEncoder jika tersedia,
 * dengan fallback manual agar kompatibel penuh di Hermes/React Native).
 */
function encodeUtf8Bytes(text: string): number[] {
  if (typeof TextEncoder !== "undefined") {
    return Array.from(new TextEncoder().encode(text));
  }

  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let codePoint = text.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return bytes;
}

/**
 * Membangun byte mentah ESC/POS untuk mencetak QR Code secara native di printer 58mm
 * menggunakan standar perintah GS ( k (Model 2, Error Correction M) dengan payload UTF-8.
 */
function buildEscPosQrCodeBytes(
  content: string,
  moduleSize = 5,
): number[] | undefined {
  const clean = content.trim();
  if (!clean) return undefined;

  const dataBytes = encodeUtf8Bytes(clean);
  if (dataBytes.length === 0) return undefined;

  const storeLen = dataBytes.length + 3;
  const pL = storeLen & 0xff;
  const pH = (storeLen >> 8) & 0xff;
  const clampedSize = Math.min(8, Math.max(3, Math.round(moduleSize)));

  return [
    // Center align
    0x1b, 0x61, 0x01,
    // QR Model 2
    0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
    // Ukuran modul QR (3..8)
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, clampedSize,
    // Error correction level M (49)
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31,
    // Simpan data QR ke buffer printer
    0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30,
    ...dataBytes,
    // Cetak QR
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30,
    // Line feed + reset align left
    0x0a, 0x1b, 0x61, 0x00,
  ];
}

/**
 * Membangun payload raw ESC/POS (Base64) untuk mencetak QR Code secara native di printer 58mm
 * menggunakan standar perintah GS ( k (Model 2, Error Correction M).
 */
export function buildEscPosQrCodeBase64(
  content: string,
  moduleSize = 5,
): string | undefined {
  const bytes = buildEscPosQrCodeBytes(content, moduleSize);
  return bytes ? bytesToBase64(bytes) : undefined;
}

const ESCPOS_INIT: readonly number[] = [
  0x1b, 0x40, // ESC @ : Initialize printer
  0x1b, 0x32, // ESC 2 : Default line spacing
  0x1b, 0x61, 0x00, // ESC a 0 : Left align
  0x1b, 0x21, 0x00, // ESC ! 0 : Normal print mode (Font A)
  0x1b, 0x45, 0x00, // ESC E 0 : Bold off
  0x1d, 0x21, 0x00, // GS ! 0  : Normal 1x1 character size
];

const ESCPOS_ALIGN_LEFT: readonly number[] = [0x1b, 0x61, 0x00];
const ESCPOS_ALIGN_CENTER: readonly number[] = [0x1b, 0x61, 0x01];
const ESCPOS_ALIGN_RIGHT: readonly number[] = [0x1b, 0x61, 0x02];

const ESCPOS_STYLE_NORMAL: readonly number[] = [
  0x1b, 0x21, 0x00, // ESC ! 0
  0x1b, 0x45, 0x00, // ESC E 0
  0x1d, 0x21, 0x00, // GS ! 0
];

// Bold + double width + double height (16 kolom per baris di kertas 58mm)
const ESCPOS_STYLE_BIG: readonly number[] = [
  0x1b, 0x21, 0x38, // ESC ! (bold | double-height | double-width)
  0x1b, 0x45, 0x01, // ESC E 1
  0x1d, 0x21, 0x11, // GS ! (2x width, 2x height)
];

// Bold + double height, lebar normal (32 kolom per baris di kertas 58mm)
const ESCPOS_STYLE_MEDIUM: readonly number[] = [
  0x1b, 0x21, 0x18, // ESC ! (bold | double-height)
  0x1b, 0x45, 0x01, // ESC E 1
  0x1d, 0x21, 0x01, // GS ! (1x width, 2x height)
];

// Bold, lebar & tinggi normal (32 kolom per baris di kertas 58mm)
const ESCPOS_STYLE_BOLD: readonly number[] = [
  0x1b, 0x21, 0x08, // ESC ! (bold)
  0x1b, 0x45, 0x01, // ESC E 1
  0x1d, 0x21, 0x00, // GS ! (1x width, 1x height)
];

const ESCPOS_BEEP: readonly number[] = [0x1b, 0x42, 0x02, 0x02];
const ESCPOS_PARTIAL_CUT: readonly number[] = [0x1d, 0x56, 0x42, 0x00]; // GS V 66 0

const ESCPOS_TAG_REGEX = /<(\/?)(CB|CM|CD|C|B|M|D|L|R)>/gi;

/**
 * Mengodekan satu baris teks bertag (<CB>, <CM>, <CD>, <C>, <B>, <M>, <D>, <L>, <R>)
 * ke byte ESC/POS, lalu mereset alignment & style setelah LF (0x0A) agar alignment
 * baris tidak tertimpa oleh tag penutup sebelum newline.
 */
function encodeTaggedLineToBytes(line: string, out: number[]): void {
  let alignChanged = false;
  let styleChanged = false;
  let lastIndex = 0;

  ESCPOS_TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = ESCPOS_TAG_REGEX.exec(line);

  while (match !== null) {
    if (match.index > lastIndex) {
      out.push(...encodeAsciiBytes(line.slice(lastIndex, match.index)));
    }

    const isClosing = match[1] === "/";
    const tag = match[2].toUpperCase();

    if (!isClosing) {
      switch (tag) {
        case "CB":
          out.push(...ESCPOS_ALIGN_CENTER, ...ESCPOS_STYLE_BIG);
          alignChanged = true;
          styleChanged = true;
          break;
        case "CM":
          out.push(...ESCPOS_ALIGN_CENTER, ...ESCPOS_STYLE_MEDIUM);
          alignChanged = true;
          styleChanged = true;
          break;
        case "CD":
          out.push(...ESCPOS_ALIGN_CENTER, ...ESCPOS_STYLE_BOLD);
          alignChanged = true;
          styleChanged = true;
          break;
        case "C":
          out.push(...ESCPOS_ALIGN_CENTER);
          alignChanged = true;
          break;
        case "L":
          out.push(...ESCPOS_ALIGN_LEFT);
          alignChanged = true;
          break;
        case "R":
          out.push(...ESCPOS_ALIGN_RIGHT);
          alignChanged = true;
          break;
        case "B":
          out.push(...ESCPOS_STYLE_BIG);
          styleChanged = true;
          break;
        case "M":
          out.push(...ESCPOS_STYLE_MEDIUM);
          styleChanged = true;
          break;
        case "D":
          out.push(...ESCPOS_STYLE_BOLD);
          styleChanged = true;
          break;
      }
    } else {
      // Reset style langsung untuk mendukung tag inline, sedangkan alignment
      // direset tepat setelah 0x0A agar baris saat ini tetap tercetak rata tengah/kanan.
      if (
        tag === "CB" ||
        tag === "CM" ||
        tag === "CD" ||
        tag === "B" ||
        tag === "M" ||
        tag === "D"
      ) {
        out.push(...ESCPOS_STYLE_NORMAL);
        styleChanged = false;
      }
    }

    lastIndex = ESCPOS_TAG_REGEX.lastIndex;
    match = ESCPOS_TAG_REGEX.exec(line);
  }

  if (lastIndex < line.length) {
    out.push(...encodeAsciiBytes(line.slice(lastIndex)));
  }

  // Akhiri baris dengan Line Feed
  out.push(0x0a);

  // Reset alignment & style di awal baris berikutnya
  if (styleChanged) {
    out.push(...ESCPOS_STYLE_NORMAL);
  }
  if (alignChanged) {
    out.push(...ESCPOS_ALIGN_LEFT);
  }
}

/**
 * Memisahkan trailing newline (paperFeed) di akhir teks struk agar QR Code selalu
 * disisipkan SEBELUM paper feed dan perintah potong kertas (GS V 66 0).
 */
function splitTrailingFeed(rawText: string): {
  bodyText: string;
  trailingFeedCount: number;
} {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let end = normalized.length;
  let trailingFeedCount = 0;

  while (end > 0 && normalized[end - 1] === "\n") {
    end -= 1;
    trailingFeedCount += 1;
  }

  return {
    bodyText: normalized.slice(0, end),
    trailingFeedCount,
  };
}

/**
 * Pure-TypeScript ESC/POS binary encoder (tanpa Node `Buffer`, `iconv-lite`, atau `EPToolkit`).
 * Mengonversi ReceiptPayload, FormattedReceipt, atau teks bertag ESC/POS menjadi
 * payload binary Base64 siap kirim ke modul native `writeBase64()`.
 *
 * Urutan byte yang dihasilkan:
 * 1. ESC @ (init) + ESC 2 (line spacing) + reset align/font
 * 2. Seluruh isi struk & footer (dengan konversi tag <CB>/<CM>/<CD>/<C>/<B>/<M>/<D>/<L>/<R>)
 * 3. QR Code native ESC/POS (jika ada) — SELALU sebelum paper feed & paper cut!
 * 4. Paper feed (baris kosong agar kertas mudah disobek)
 * 5. Buzzer opsional (ESC B) & Paper cut opsional (GS V 66 0)
 */
export function encodeEscPosReceiptBase64(
  input: ReceiptPayload | FormattedReceipt | string,
  options?: EscPosEncodeOptions,
): string {
  const formatted: FormattedReceipt =
    typeof input === "string"
      ? { text: input }
      : "text" in input
        ? input
        : formatReceipt(input);

  const bytes: number[] = [...ESCPOS_INIT];
  const { bodyText, trailingFeedCount } = splitTrailingFeed(formatted.text);

  if (bodyText.length > 0) {
    const lines = bodyText.split("\n");
    for (const line of lines) {
      encodeTaggedLineToBytes(line, bytes);
    }
  }

  // Sisipkan QR Code SEBELUM paperFeed dan cut agar tidak terpotong ke struk berikutnya
  let qrBytes: number[] | undefined;
  if (typeof input !== "string" && !("text" in input) && input.qrData) {
    qrBytes = buildEscPosQrCodeBytes(input.qrData);
  } else if (formatted.qrBase64Command) {
    const decoded = base64ToBytes(formatted.qrBase64Command);
    if (decoded.length > 0) {
      qrBytes = decoded;
    }
  }

  if (qrBytes && qrBytes.length > 0) {
    bytes.push(0x0a); // 1 baris jarak antara footer dan QR Code
    bytes.push(...qrBytes);
  }

  const explicitFeedLines =
    typeof input !== "string" &&
    !("text" in input) &&
    typeof input.feedLines === "number" &&
    Number.isFinite(input.feedLines)
      ? Math.min(8, Math.max(0, Math.floor(input.feedLines)))
      : undefined;

  // Paper feed sebelum cut agar kertas melewati tear-bar / auto-cutter
  const feedCount =
    explicitFeedLines !== undefined
      ? explicitFeedLines
      : trailingFeedCount > 0
        ? Math.min(trailingFeedCount, 8)
        : options?.tailingLine === false
          ? 0
          : 3;
  for (let i = 0; i < feedCount; i++) {
    bytes.push(0x0a);
  }

  if (options?.beep === true) {
    bytes.push(...ESCPOS_BEEP);
  }

  if (options?.cut !== false) {
    bytes.push(...ESCPOS_PARTIAL_CUT);
  }

  return bytesToBase64(bytes);
}

/**
 * Merakit seluruh bagian struk 58mm menjadi teks bertag ESC/POS siap cetak.
 */
export function formatReceipt(payload: ReceiptPayload): FormattedReceipt {
  const sections: string[] = [];

  // 1. Header Toko
  sections.push(
    formatStoreHeader(
      payload.storeName,
      payload.storeAddress,
      payload.storePhone,
    ),
  );
  sections.push(divider("="));

  if (payload.title) {
    const cleanTitle = sanitizeThermalText(payload.title).toUpperCase();
    if (cleanTitle) {
      for (const titleLine of wrapText(cleanTitle, RECEIPT_WIDTH)) {
        sections.push(`<C>${titleLine}</C>`);
      }
      sections.push(divider("-"));
    }
  }

  // 2. Metadata Transaksi
  const metaLines: string[] = [];
  if (payload.orderNumber) {
    metaLines.push(keyValueRow("No. Order", payload.orderNumber));
  }
  if (payload.dateText) {
    metaLines.push(keyValueRow("Tanggal", payload.dateText));
  }
  if (payload.cashierName) {
    metaLines.push(keyValueRow("Kasir", payload.cashierName));
  }
  if (payload.customerName) {
    metaLines.push(keyValueRow("Pelanggan", payload.customerName));
  }
  if (payload.customerPhone) {
    metaLines.push(keyValueRow("No. HP", payload.customerPhone));
  }
  if (payload.estimatedCompletion) {
    metaLines.push(keyValueRow("Estimasi", payload.estimatedCompletion));
  }
  if (metaLines.length > 0) {
    sections.push(metaLines.join("\n"));
    sections.push(divider("-"));
  }

  // 3. Header & Daftar Item (3 kolom: Item | Qty | Total)
  const colHeader = [
    "Item".padEnd(ITEM_NAME_COL_WIDTH, " "),
    "Qty".padStart(ITEM_QTY_COL_WIDTH, " "),
    "Subtotal".padStart(ITEM_SUBTOTAL_COL_WIDTH, " "),
  ].join(" ");
  sections.push(colHeader);
  sections.push(divider("-"));

  const mode = payload.longNameMode ?? "wrap";
  const itemLines = payload.items.map((item) => formatItemRow(item, mode));
  sections.push(itemLines.join("\n"));
  sections.push(divider("-"));

  // 4. Ringkasan Pembayaran
  sections.push(formatPaymentSummary(payload.summary));

  // 5. Catatan (opsional)
  if (payload.notes) {
    sections.push(divider("-"));
    sections.push(
      wrapText(`Catatan: ${payload.notes}`, RECEIPT_WIDTH).join("\n"),
    );
  }

  // 6. Footer & Paper Feed
  sections.push(divider("="));
  const footerText =
    payload.footer ||
    "Terima kasih atas kepercayaan Anda. Simpan struk ini saat pengambilan.";
  for (const line of wrapText(footerText, RECEIPT_WIDTH)) {
    sections.push(`<C>${line}</C>`);
  }

  const text = sections.join("\n") + paperFeed(payload.feedLines ?? 3);

  return {
    text,
    logoBase64: payload.logoBase64,
    qrBase64Command: payload.qrData
      ? buildEscPosQrCodeBase64(payload.qrData)
      : undefined,
  };
}

/**
 * Struk uji coba (Test Print) untuk memastikan kertas 58mm terpasang benar
 * dan alignment 32 karakter presisi.
 */
export function formatTestReceipt(
  printerName: string,
  storeName = "LAUNDRIFY",
): string {
  const now = new Date().toLocaleString("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  return [
    formatStoreHeader(storeName),
    divider("="),
    "<C>TEST PRINT THERMAL 58MM</C>",
    divider("-"),
    keyValueRow("Printer", printerName || "Bluetooth 58mm"),
    keyValueRow("Waktu", now),
    keyValueRow("Lebar", "32 Karakter"),
    divider("-"),
    "12345678901234567890123456789012",
    formatItemRow({
      name: "Cuci Kering Setrika Express",
      quantity: 3,
      unit: "kg",
      unitPrice: 8000,
      subtotal: 24000,
    }),
    divider("-"),
    keyValueRow("Status", "SIAP DIGUNAKAN"),
    divider("="),
    "<C>Kertas & koneksi OK!</C>",
    paperFeed(3),
  ].join("\n");
}

/**
 * Konverter langsung dari entitas OrderWithDetails Laundrify ke ReceiptPayload 58mm.
 */
export function formatOrderToReceiptPayload(
  order: OrderWithDetails,
  settingsMap?: Record<string, string>,
): ReceiptPayload {
  const storeName =
    settingsMap?.business_name?.trim() ||
    settingsMap?.laundry_name?.trim() ||
    "LAUNDRIFY";
  const storeAddress =
    settingsMap?.business_address?.trim() ||
    settingsMap?.laundry_address?.trim() ||
    undefined;
  const storePhone =
    settingsMap?.business_phone?.trim() ||
    settingsMap?.laundry_phone?.trim() ||
    undefined;
  const footer =
    settingsMap?.invoice_footer ||
    "Terima kasih atas kepercayaan Anda. Simpan struk ini saat pengambilan.";

  const paid = order.paid ?? 0;
  const total = order.total ?? 0;
  const remaining = Math.max(0, order.remaining ?? total - paid);
  const change = paid > total ? paid - total : 0;

  return {
    storeName,
    storeAddress,
    storePhone,
    title: "STRUK LAUNDRY",
    orderNumber: order.order_number,
    dateText: order.order_date,
    customerName: order.customer_name || "Pelanggan Umum",
    customerPhone: order.customer_phone || undefined,
    estimatedCompletion: order.estimated_completion || undefined,
    items: order.items.map((item) => ({
      name: item.service_name,
      quantity: item.quantity,
      unit: item.unit,
      unitPrice: item.price,
      subtotal: item.subtotal,
      badge: item.paid_by_subscription_id
        ? "Kuota Member"
        : item.item_type === "package"
          ? "Paket Baru"
          : undefined,
    })),
    summary: {
      subtotal: order.subtotal,
      memberDiscount: order.member_discount,
      discount: order.discount,
      total,
      cashPaid: paid,
      change: change > 0 ? change : undefined,
      remaining,
    },
    notes: order.notes || undefined,
    footer,
    qrData: order.order_number,
    feedLines: 3,
  };
}

function fitKeyValueRow(label: string, value: string, width: number): string {
  const safeLabel = sanitizeThermalText(label);
  const safeValue = sanitizeThermalText(value);
  const maxValueLen = Math.max(1, width - safeLabel.length - 1);
  const fittedValue =
    safeValue.length > maxValueLen
      ? truncateText(safeValue, maxValueLen)
      : safeValue;
  return keyValueRow(safeLabel, fittedValue, width);
}

function formatLabelDate(orderDate?: string | null): string | undefined {
  if (!orderDate) return undefined;
  const parsed = new Date(orderDate);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleDateString("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }
  return orderDate;
}

/**
 * Memformat 1 label laundry thermal (58mm = 32 kolom, 88mm = 48 kolom)
 * menjadi FormattedReceipt bertag ESC/POS siap kirim ke encodeEscPosReceiptBase64
 * agar bisa dicetak satu per satu dan langsung disobek di tear bar printer.
 */
export function formatSingleThermalLabel(
  payload: ThermalLabelPayload,
): FormattedReceipt {
  const paperWidth: 58 | 88 = payload.paperWidth === 88 ? 88 : 58;
  const width = paperWidth === 88 ? RECEIPT_WIDTH_88MM : RECEIPT_WIDTH;
  const doubleWidthCols = Math.floor(width / 2);

  const safeTotalLabels = Math.max(
    1,
    Math.floor(Number(payload.totalLabels) || 1),
  );
  const safeLabelIndex = Math.min(
    safeTotalLabels,
    Math.max(1, Math.floor(Number(payload.labelIndex) || 1)),
  );

  const sections: string[] = [];

  // 1. Header Toko rata tengah
  const cleanStoreName =
    sanitizeThermalText(payload.storeName).toUpperCase() || "LAUNDRIFY";
  const headerLines: string[] = [];
  if (cleanStoreName.length <= doubleWidthCols) {
    headerLines.push(`<CB>${cleanStoreName}</CB>`);
  } else {
    for (const part of wrapText(cleanStoreName, width)) {
      headerLines.push(`<CM>${part}</CM>`);
    }
  }

  if (paperWidth === 88 && payload.storeTagline) {
    const cleanTagline = sanitizeThermalText(payload.storeTagline);
    if (cleanTagline) {
      for (const line of wrapText(cleanTagline, width)) {
        headerLines.push(`<C>${line}</C>`);
      }
    }
  }
  sections.push(headerLines.join("\n"));
  sections.push(divider("=", width));

  // 2. Penanda nomor label mencolok di tengah
  const counterText = `LABEL ${safeLabelIndex} / ${safeTotalLabels}`;
  if (counterText.length <= doubleWidthCols) {
    sections.push(`<CB>${counterText}</CB>`);
  } else {
    sections.push(`<CM>${truncateText(counterText, width)}</CM>`);
  }
  sections.push(divider("-", width));

  // 3. Metadata order ringkas
  const metaLines: string[] = [
    fitKeyValueRow("No. Order", payload.orderNumber || "-", width),
  ];
  const cleanDate = sanitizeThermalText(payload.dateText);
  if (cleanDate) {
    metaLines.push(fitKeyValueRow("Tanggal", cleanDate, width));
  }
  metaLines.push(
    fitKeyValueRow("Pelanggan", payload.customerName || "Pelanggan Umum", width),
  );
  const cleanPhone = sanitizeThermalText(payload.customerPhone);
  if (cleanPhone) {
    metaLines.push(fitKeyValueRow("No. HP", cleanPhone, width));
  }
  sections.push(metaLines.join("\n"));
  sections.push(divider("-", width));

  // 4. Ringkasan layanan
  const cleanItems = sanitizeThermalText(payload.itemsSummary) || "-";
  sections.push(wrapText(`Layanan: ${cleanItems}`, width).join("\n"));
  sections.push(divider("-", width));

  // 5. Status pembayaran rata tengah & tebal
  const cleanPayment =
    sanitizeThermalText(payload.paymentStatusText) || "BELUM LUNAS";
  if (cleanPayment.length <= width) {
    sections.push(`<CM>${cleanPayment}</CM>`);
  } else {
    sections.push(
      wrapText(cleanPayment, width)
        .map((line) => `<CD>${line}</CD>`)
        .join("\n"),
    );
  }

  // 6. Catatan tambahan (opsional)
  const cleanNotes = sanitizeThermalText(payload.notes);
  if (cleanNotes) {
    sections.push(divider("-", width));
    sections.push(wrapText(`Catatan: ${cleanNotes}`, width).join("\n"));
  }

  // 7. Penutup + paper feed agar label melewati tear bar printer
  sections.push(divider("=", width));
  const text = sections.join("\n") + paperFeed(payload.feedLines ?? 3);

  return { text };
}

/**
 * Konverter langsung dari entitas OrderWithDetails Laundrify ke ThermalLabelPayload.
 */
export function formatOrderToLabelPayload(
  order: OrderWithDetails,
  labelIndex: number,
  totalLabels: number,
  settingsMap?: Record<string, string>,
  paperWidth: 58 | 88 = 58,
): ThermalLabelPayload {
  const storeName =
    settingsMap?.business_name?.trim() ||
    settingsMap?.laundry_name?.trim() ||
    "LAUNDRIFY";
  const storeTagline =
    settingsMap?.business_tagline?.trim() ||
    settingsMap?.laundry_tagline?.trim() ||
    "LAUNDRY & DRY CLEAN";

  const itemsSummary =
    order.items
      ?.map((it) => `${it.service_name} (${it.quantity} ${it.unit})`)
      .join(", ") || "-";

  const paid = order.paid ?? order.paid_amount ?? 0;
  const total = order.total ?? 0;
  const remaining = Math.max(0, order.remaining ?? total - paid);
  const isPaid = order.payment_status === "paid" || remaining <= 0;
  const paymentStatusText = isPaid
    ? "LUNAS"
    : `BELUM LUNAS (Sisa ${formatRupiah(remaining, true)})`;

  const safeTotalLabels = Math.max(1, Math.floor(Number(totalLabels) || 1));
  const safeLabelIndex = Math.min(
    safeTotalLabels,
    Math.max(1, Math.floor(Number(labelIndex) || 1)),
  );

  return {
    storeName,
    storeTagline,
    orderNumber: order.order_number,
    dateText: formatLabelDate(order.order_date),
    customerName: order.customer_name || "Pelanggan Umum",
    customerPhone: order.customer_phone || undefined,
    itemsSummary,
    paymentStatusText,
    notes: order.notes || undefined,
    labelIndex: safeLabelIndex,
    totalLabels: safeTotalLabels,
    paperWidth: paperWidth === 88 ? 88 : 58,
    feedLines: 3,
  };
}
