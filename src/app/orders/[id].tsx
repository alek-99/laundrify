import {
  AlertCircle,
  Award,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  Send,
  Tag,
  Trash2,
  User,
} from "lucide-react-native";

import {
  router,
  useFocusEffect,
  useLocalSearchParams,
} from "expo-router";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  ORDER_STATUS_BADGE,
  ORDER_STATUS_LABELS,
} from "../../constants/order.presentation";

import {
  PrintButton,
  PrinterStatusBadge,
} from "@/components/printer/PrintButton";
import { PrinterSelectorModal } from "@/components/printer/PrinterSelectorModal";
import {
  getThermalPrinterState,
  useThermalPrinter,
} from "@/hooks/useThermalPrinter";
import { formatSingleThermalLabel } from "@/utils/receiptFormatter";
import {
  Button,
  Card,
  Page,
  money,
} from "../../components/ui";

import { InvoiceService } from "../../services/invoice.service";

import {
  deleteOrder,
  getOrderById,
  updateOrderStatus,
} from "../../services/order.service";

import { PrintService } from "../../services/print.service";
import { WhatsAppService } from "../../services/whatsapp.service";

import type { OrderStatus } from "../../types/database";

// =====================================================
// CONFIGURATION
// =====================================================

const UI = {
  background: "#F1F3F6",
  white: "#FFFFFF",
  inset: "#E9EDF2",
  text: "#202938",
  muted: "#8993A2",
  border: "#E1E6ED",
  primary: "#2855D9",
  primaryLight: "#EDF2FF",
  green: "#15803D",
  greenLight: "#DCFCE7",
  amber: "#B45309",
  amberLight: "#FEF3C7",
  red: "#DC2626",
  redLight: "#FEE2E2",
};

type ThermalPaperWidth = 58 | 88;
const LABEL_COUNT_PRESETS = [1, 2, 3, 4] as const;
const MAX_LABEL_COUNT = 20;

// Pastikan path ini sesuai lokasi OrderDetail.tsx.
const PREMIUM_LOGO_ASSET = require("@/assets/images/premiumlogo.png");

const NEXT_STATUS: Record<string, OrderStatus | null> = {
  received: "processing",
  processing: "ready",
  ready: "completed",
  completed: null,
};

const NEXT_STATUS_LABEL: Record<string, string> = {
  received: "Mulai Dikerjakan (Diproses) →",
  processing: "Cucian Selesai (Siap Diambil) →",
  ready: "Serahkan ke Pelanggan (Selesai) ✓",
};

// =====================================================
// REUSABLE LABEL COMPONENTS
// =====================================================

interface SheetLabelItemProps {
  slotNumber: number;
  totalSlots: number;
  logoText: string;
  logoSubtext?: string;
  logoUri?: string | null;
  customerName: string;
  orderId: string;
  keterangan: string;
  phone: string;
  paymentStatusLabel: string;
  isPaid: boolean;
  paperWidth: ThermalPaperWidth;
}

interface LabelBrandProps {
  logoUri?: string | null;
  logoText: string;
  logoSubtext?: string;
  paperWidth: ThermalPaperWidth;
}

/**
 * Logo outlet.
 *
 * Prioritas:
 * 1. Logo outlet dari database.
 * 2. Logo lokal premiumlogo.png.
 *
 * Jika gambar URL gagal dimuat, otomatis fallback.
 */
function LabelBrand({
  logoUri,
  logoText,
  logoSubtext,
  paperWidth,
}: LabelBrandProps) {
  const [imageError, setImageError] = useState(false);

  useEffect(() => {
    setImageError(false);
  }, [logoUri]);

  const remoteLogo = logoUri?.trim();

  const imageSource =
    remoteLogo && !imageError
      ? { uri: remoteLogo }
      : PREMIUM_LOGO_ASSET;

  return (
    <View style={s.labelBrand}>
      <Image
        source={imageSource}
        style={[
          s.labelLogo,
          paperWidth === 58
            ? s.labelLogo58
            : s.labelLogo88,
        ]}
        resizeMode="contain"
        onError={() => setImageError(true)}
      />

      <View style={s.labelBrandText}>
        <Text
          style={s.labelBrandName}
          numberOfLines={1}
        >
          {logoText}
        </Text>

        {paperWidth === 88 && !!logoSubtext && (
          <Text
            style={s.labelBrandSub}
            numberOfLines={1}
          >
            {logoSubtext}
          </Text>
        )}
      </View>
    </View>
  );
}

// =====================================================
// LABEL INFORMATION
// =====================================================

interface LabelInfoProps {
  label: string;
  value: string;
  paperWidth: ThermalPaperWidth;
  bold?: boolean;
  multiline?: boolean;
}

function LabelInfo({
  label,
  value,
  paperWidth,
  bold = false,
  multiline = false,
}: LabelInfoProps) {
  return (
    <View style={s.labelInfoRow}>
      <Text
        style={[
          s.labelInfoTitle,
          paperWidth === 58 && s.labelInfoTitle58,
        ]}
      >
        {label}
      </Text>

      <Text
        style={[
          s.labelInfoValue,
          paperWidth === 58 && s.labelInfoValue58,
          bold && s.labelInfoBold,
        ]}
        numberOfLines={multiline ? 2 : 1}
      >
        {value || "-"}
      </Text>
    </View>
  );
}

// =====================================================
// THERMAL LABEL
// =====================================================

function SheetLabelItem({
  slotNumber,
  totalSlots,
  logoText,
  logoSubtext = "LAUNDRY & DRY CLEAN",
  logoUri,
  customerName,
  orderId,
  keterangan,
  phone,
  paymentStatusLabel,
  isPaid,
  paperWidth,
}: SheetLabelItemProps) {
  const is58mm = paperWidth === 58;

  return (
    <View
      style={[
        s.labelContainer,
        is58mm
          ? s.labelContainer58
          : s.labelContainer88,
      ]}
    >
      {/* HEADER */}
      <View style={s.labelHeader}>
        <LabelBrand
          logoUri={logoUri}
          logoText={logoText}
          logoSubtext={logoSubtext}
          paperWidth={paperWidth}
        />

        <Text style={s.labelNumber}>
          LABEL {slotNumber} / {totalSlots}
        </Text>
      </View>

      <View style={s.labelDivider} />

      {/* CUSTOMER INFORMATION */}
      <View style={s.labelInfo}>
        <LabelInfo
          label="Nama"
          value={customerName}
          paperWidth={paperWidth}
          bold
        />

        <LabelInfo
          label="Order"
          value={orderId}
          paperWidth={paperWidth}
        />

        <LabelInfo
          label="Layanan"
          value={keterangan}
          paperWidth={paperWidth}
          multiline={!is58mm}
        />

        <LabelInfo
          label="Telepon"
          value={phone}
          paperWidth={paperWidth}
        />
      </View>

      <View style={s.labelDivider} />

      {/* PAYMENT STATUS */}
      <View style={s.labelPayment}>
        <Text style={s.labelPaymentTitle}>
          PEMBAYARAN
        </Text>

        <Text
          style={[
            s.labelPaymentStatus,
            {
              color: isPaid
                ? UI.green
                : UI.red,
            },
          ]}
          numberOfLines={2}
        >
          {paymentStatusLabel}
        </Text>
      </View>
    </View>
  );
}

// =====================================================
// PRINT LABEL MODAL
// =====================================================

interface PrintLabelModalProps {
  visible: boolean;
  labelsPerSheet: string;
  onChangeLabelsPerSheet: (val: string) => void;
  paperWidth: ThermalPaperWidth;
  onChangePaperWidth: (width: ThermalPaperWidth) => void;
  onClose: () => void;
  onPrintNext: () => void;
  onReprintLabel: (labelIndex: number) => void;
  onOpenPrinterSelector: () => void;
  printedCount: number;
  isPrintingLabel: boolean;
  printingLabelNumber: number | null;
  isReprintingLabel: boolean;
  reprintedLabel: number | null;
  printError: string | null;
  isNativeSupported: boolean;
  order: any;
  isPaid: boolean;
}

export function PrintLabelModal({
  visible,
  labelsPerSheet,
  onChangeLabelsPerSheet,
  paperWidth,
  onChangePaperWidth,
  onClose,
  onPrintNext,
  onReprintLabel,
  onOpenPrinterSelector,
  printedCount,
  isPrintingLabel,
  printingLabelNumber,
  isReprintingLabel,
  reprintedLabel,
  printError,
  isNativeSupported,
  order,
  isPaid,
}: PrintLabelModalProps) {
  const parsedCount = Number(labelsPerSheet);
  const count =
    Number.isFinite(parsedCount) && parsedCount >= 1
      ? Math.min(MAX_LABEL_COUNT, Math.floor(parsedCount))
      : 1;

  const isSessionStarted = printedCount > 0;
  const isCompleted = printedCount >= count;
  const isMidway = isSessionStarted && !isCompleted;
  const controlsLocked = isPrintingLabel || isSessionStarted;
  const activeLabelNumber = isCompleted ? count : printedCount + 1;
  const progressPercent = Math.min(
    100,
    Math.round((printedCount / count) * 100),
  );

  const logoText =
    order?.business_name ||
    order?.outlet_name ||
    order?.store_name ||
    "LAUNDRIFY";

  const logoSubtext =
    order?.outlet_tagline ||
    "LAUNDRY & DRY CLEAN";

  const logoUri =
    order?.outlet_logo?.trim() ||
    order?.logo_url?.trim() ||
    null;

  const customerName =
    order?.customer_name || "-";

  const orderId =
    order?.order_number ||
    String(order?.id || "-");

  const keterangan =
    order?.items
      ?.map(
        (it: any) =>
          `${it.service_name} (${it.quantity} ${it.unit})`,
      )
      .join(", ") ||
    order?.notes ||
    "-";

  const phone =
    order?.customer_phone || "-";

  const paymentStatusLabel = isPaid
    ? "LUNAS ✓"
    : `BELUM LUNAS (${money(order?.remaining || 0)})`;

  const primaryInitialLabel = !isNativeSupported
    ? count === 1
      ? "Cetak 1 Label"
      : `Cetak Semua (${count} Label)`
    : count === 1
      ? "Cetak Label"
      : `Cetak Label 1 / ${count}`;

  const primaryNextLabel = `Cetak Label Berikutnya (${printedCount + 1} / ${count}) →`;

  const headerCloseText = isCompleted
    ? "Tutup"
    : isMidway
      ? "Selesai"
      : "Batal";

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <View style={s.modalBackdrop}>
        <View style={s.modalSheet}>
          {/* HEADER */}
          <View style={s.modalHeader}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={s.modalTitle}>
                Cetak Label
              </Text>

              <Text style={s.modalSubtitle}>
                {isNativeSupported
                  ? "Cetak satu per satu di printer thermal — tinggal sobek."
                  : "Atur ukuran dan jumlah label pesanan."}
              </Text>
            </View>

            <Pressable
              onPress={onClose}
              disabled={isPrintingLabel}
              style={isPrintingLabel ? s.controlDisabled : undefined}
            >
              <Text style={s.modalClose}>
                {headerCloseText}
              </Text>
            </Pressable>
          </View>

          {/* LIVE PRINTER STATUS BAR */}
          <View style={s.modalPrinterBar}>
            <PrinterStatusBadge
              onPress={
                isPrintingLabel
                  ? undefined
                  : onOpenPrinterSelector
              }
            />

            <Pressable
              onPress={onOpenPrinterSelector}
              disabled={isPrintingLabel}
              style={[
                s.changePrinterBtn,
                isPrintingLabel && s.controlDisabled,
              ]}
            >
              <Text style={s.changePrinterText}>
                Pilih Printer
              </Text>
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {/* PAPER WIDTH */}
            <Text style={s.controlLabel}>
              UKURAN KERTAS
            </Text>

            <View
              style={[
                s.presetRow,
                controlsLocked && s.controlDisabled,
              ]}
            >
              {([58, 88] as ThermalPaperWidth[]).map(
                (width) => {
                  const active = paperWidth === width;

                  return (
                    <Pressable
                      key={width}
                      disabled={controlsLocked}
                      onPress={() =>
                        onChangePaperWidth(width)
                      }
                      style={[
                        s.presetBtn,
                        active && s.presetBtnActive,
                      ]}
                    >
                      <Text
                        style={[
                          s.presetBtnText,
                          active && s.presetBtnTextActive,
                        ]}
                      >
                        {width} mm
                      </Text>

                      <Text
                        style={[
                          s.presetSubText,
                          active && s.presetSubTextActive,
                        ]}
                      >
                        {width === 58
                          ? "Thermal kecil"
                          : "Thermal lebar"}
                      </Text>
                    </Pressable>
                  );
                },
              )}
            </View>

            {/* LABEL COUNT */}
            <Text style={s.controlLabel}>
              JUMLAH LABEL
            </Text>

            <View
              style={[
                s.presetRow,
                controlsLocked && s.controlDisabled,
              ]}
            >
              {LABEL_COUNT_PRESETS.map((preset) => {
                const active = count === preset;

                return (
                  <Pressable
                    key={preset}
                    disabled={controlsLocked}
                    onPress={() =>
                      onChangeLabelsPerSheet(
                        String(preset),
                      )
                    }
                    style={[
                      s.presetChipBtn,
                      active && s.presetBtnActive,
                    ]}
                  >
                    <Text
                      style={[
                        s.presetBtnText,
                        active && s.presetBtnTextActive,
                      ]}
                    >
                      {preset}
                    </Text>

                    <Text
                      style={[
                        s.presetSubText,
                        active && s.presetSubTextActive,
                      ]}
                    >
                      Label
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* MANUAL STEPPER */}
            <View
              style={[
                s.copiesRow,
                controlsLocked && s.controlDisabled,
              ]}
            >
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={s.copiesLabel}>
                  Jumlah label
                </Text>

                <Text style={s.copiesHint}>
                  {isSessionStarted
                    ? "Terkunci selama proses cetak berjalan"
                    : `Pilih 1 sampai ${MAX_LABEL_COUNT} label`}
                </Text>
              </View>

              <View style={s.stepper}>
                <Pressable
                  disabled={controlsLocked || count <= 1}
                  onPress={() =>
                    onChangeLabelsPerSheet(
                      String(Math.max(1, count - 1)),
                    )
                  }
                  style={[
                    s.stepperBtn,
                    (controlsLocked || count <= 1) &&
                      s.controlDisabled,
                  ]}
                >
                  <Minus
                    size={16}
                    color={UI.text}
                  />
                </Pressable>

                <TextInput
                  editable={!controlsLocked}
                  value={labelsPerSheet}
                  onChangeText={(value) => {
                    const digits = value.replace(
                      /[^0-9]/g,
                      "",
                    );
                    if (!digits) {
                      onChangeLabelsPerSheet("");
                      return;
                    }
                    const num = Math.min(
                      MAX_LABEL_COUNT,
                      Math.max(1, Number(digits)),
                    );
                    onChangeLabelsPerSheet(String(num));
                  }}
                  onBlur={() => {
                    onChangeLabelsPerSheet(String(count));
                  }}
                  keyboardType="numeric"
                  style={s.stepperInput}
                />

                <Pressable
                  disabled={
                    controlsLocked || count >= MAX_LABEL_COUNT
                  }
                  onPress={() =>
                    onChangeLabelsPerSheet(
                      String(
                        Math.min(MAX_LABEL_COUNT, count + 1),
                      ),
                    )
                  }
                  style={[
                    s.stepperBtn,
                    (controlsLocked ||
                      count >= MAX_LABEL_COUNT) &&
                      s.controlDisabled,
                  ]}
                >
                  <Plus
                    size={16}
                    color={UI.text}
                  />
                </Pressable>
              </View>
            </View>

            {/* PREVIEW */}
            <View style={s.previewHeader}>
              <Text style={s.controlLabel}>
                PRATINJAU LABEL AKTIF
              </Text>

              <Text style={s.previewMeta}>
                {paperWidth} MM · LABEL {activeLabelNumber} /{" "}
                {count}
              </Text>
            </View>

            <View style={s.paperPreviewCenter}>
              <View
                style={[
                  s.paperSheetPreview,
                  paperWidth === 58
                    ? s.paperWidth58
                    : s.paperWidth88,
                ]}
              >
                <View style={s.paperTopBar}>
                  <Text style={s.paperTopTitle}>
                    THERMAL {paperWidth} MM
                  </Text>

                  <Text style={s.paperTopBadge}>
                    LABEL {activeLabelNumber} / {count}
                  </Text>
                </View>

                <View style={s.sheetStack}>
                  <SheetLabelItem
                    slotNumber={activeLabelNumber}
                    totalSlots={count}
                    logoText={logoText}
                    logoSubtext={logoSubtext}
                    logoUri={logoUri}
                    customerName={customerName}
                    orderId={orderId}
                    keterangan={keterangan}
                    phone={phone}
                    paymentStatusLabel={paymentStatusLabel}
                    isPaid={isPaid}
                    paperWidth={paperWidth}
                  />

                  <View style={s.cutLineRow}>
                    <View style={s.cutDash} />

                    <Text style={s.cutText}>
                      SOBEK DI TEAR BAR PRINTER
                    </Text>

                    <View style={s.cutDash} />
                  </View>
                </View>
              </View>
            </View>
          </ScrollView>

          {/* INLINE PROGRESS / COMPLETION / ERROR BANNERS */}
          {isMidway && (
            <View style={s.progressBanner}>
              <View style={s.progressHeaderRow}>
                <CheckCircle2
                  size={16}
                  color={UI.primary}
                />
                <Text style={s.progressTitle}>
                  Label {printedCount} / {count} selesai
                  dicetak ✓
                </Text>
              </View>

              <View style={s.progressTrack}>
                <View
                  style={[
                    s.progressFill,
                    { width: `${progressPercent}%` },
                  ]}
                />
              </View>

              <Text style={s.progressHelper}>
                Sobek label di printer thermal, lalu tekan
                tombol di bawah untuk mencetak label
                berikutnya.
              </Text>
            </View>
          )}

          {isCompleted && (
            <View style={s.completeBanner}>
              <View style={s.progressHeaderRow}>
                <CheckCircle2
                  size={18}
                  color={UI.green}
                />
                <Text style={s.completeTitle}>
                  Semua {count} Label Selesai Dicetak ✓
                </Text>
              </View>

              <View style={s.progressTrackComplete}>
                <View style={s.progressFillComplete} />
              </View>

              <Text style={s.completeHelper}>
                Seluruh label sudah dicetak dan dicatat ke
                riwayat cetak.
              </Text>
            </View>
          )}

          {reprintedLabel !== null && !isPrintingLabel && (
            <View style={s.reprintNotice}>
              <Check size={14} color={UI.green} />
              <Text style={s.reprintNoticeText}>
                {!isNativeSupported
                  ? count === 1
                    ? "Label berhasil dicetak ulang ✓"
                    : `Semua ${count} label berhasil dicetak ulang ✓`
                  : `Label ${reprintedLabel} berhasil dicetak ulang ✓`}
              </Text>
            </View>
          )}

          {printError ? (
            <View style={s.labelErrorBox}>
              <AlertCircle size={15} color={UI.red} />
              <Text style={s.labelErrorText}>
                {printError}
              </Text>
            </View>
          ) : null}

          {/* STEP-BY-STEP FOOTER ACTIONS */}
          <View style={s.modalFooter}>
            {!isSessionStarted ? (
              <Pressable
                onPress={onPrintNext}
                disabled={isPrintingLabel}
                style={({ pressed }) => [
                  s.labelPrimaryBtn,
                  isPrintingLabel && s.controlDisabled,
                  pressed && s.btnPressed,
                ]}
              >
                {isPrintingLabel ? (
                  <ActivityIndicator
                    size="small"
                    color={UI.white}
                  />
                ) : (
                  <Printer size={17} color={UI.white} />
                )}
                <Text style={s.labelPrimaryBtnText}>
                  {isPrintingLabel
                    ? !isNativeSupported
                      ? count === 1
                        ? "Mencetak Label..."
                        : `Mencetak ${count} Label...`
                      : count === 1
                        ? "Mencetak Label..."
                        : `Mencetak Label ${printingLabelNumber ?? 1} / ${count}...`
                    : primaryInitialLabel}
                </Text>
              </Pressable>
            ) : isMidway ? (
              <View style={s.footerActionStack}>
                <Pressable
                  onPress={onPrintNext}
                  disabled={isPrintingLabel}
                  style={({ pressed }) => [
                    s.labelPrimaryBtn,
                    isPrintingLabel && s.controlDisabled,
                    pressed && s.btnPressed,
                  ]}
                >
                  {isPrintingLabel && !isReprintingLabel ? (
                    <ActivityIndicator
                      size="small"
                      color={UI.white}
                    />
                  ) : (
                    <Printer size={17} color={UI.white} />
                  )}
                  <Text style={s.labelPrimaryBtnText}>
                    {isPrintingLabel && !isReprintingLabel
                      ? `Mencetak Label ${printingLabelNumber ?? printedCount + 1} / ${count}...`
                      : primaryNextLabel}
                  </Text>
                </Pressable>

                <View style={s.footerSecondaryRow}>
                  <Pressable
                    onPress={() =>
                      onReprintLabel(printedCount)
                    }
                    disabled={isPrintingLabel}
                    style={({ pressed }) => [
                      s.labelSecondaryBtn,
                      { flex: 1 },
                      isPrintingLabel && s.controlDisabled,
                      pressed && s.btnPressed,
                    ]}
                  >
                    {isPrintingLabel && isReprintingLabel ? (
                      <ActivityIndicator
                        size="small"
                        color={UI.primary}
                      />
                    ) : (
                      <RefreshCw
                        size={14}
                        color={UI.primary}
                      />
                    )}
                    <Text style={s.labelSecondaryBtnText}>
                      {isPrintingLabel && isReprintingLabel
                        ? `Mencetak Ulang ${printedCount}...`
                        : `Cetak Ulang Label ${printedCount}`}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={onClose}
                    disabled={isPrintingLabel}
                    style={({ pressed }) => [
                      s.labelGhostBtn,
                      isPrintingLabel && s.controlDisabled,
                      pressed && s.btnPressed,
                    ]}
                  >
                    <Text style={s.labelGhostBtnText}>
                      Selesai
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={s.footerActionStack}>
                <Pressable
                  onPress={onClose}
                  disabled={isPrintingLabel}
                  style={({ pressed }) => [
                    s.labelCompleteBtn,
                    isPrintingLabel && s.controlDisabled,
                    pressed && s.btnPressed,
                  ]}
                >
                  <Check size={17} color={UI.white} />
                  <Text style={s.labelPrimaryBtnText}>
                    Tutup
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => onReprintLabel(count)}
                  disabled={isPrintingLabel}
                  style={({ pressed }) => [
                    s.labelSecondaryBtn,
                    isPrintingLabel && s.controlDisabled,
                    pressed && s.btnPressed,
                  ]}
                >
                  {isPrintingLabel && isReprintingLabel ? (
                    <ActivityIndicator
                      size="small"
                      color={UI.primary}
                    />
                  ) : (
                    <RefreshCw
                      size={14}
                      color={UI.primary}
                    />
                  )}
                  <Text style={s.labelSecondaryBtnText}>
                    {isPrintingLabel && isReprintingLabel
                      ? !isNativeSupported
                        ? count === 1
                          ? "Mencetak Ulang Label..."
                          : "Mencetak Ulang Semua Label..."
                        : `Mencetak Ulang Label ${count}...`
                      : !isNativeSupported
                        ? count === 1
                          ? "Cetak Ulang Label"
                          : "Cetak Ulang Semua Label"
                        : `Cetak Ulang Label ${count}`}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

// =====================================================
// ORDER DETAIL PAGE
// =====================================================

export default function OrderDetail() {
  const { id } = useLocalSearchParams<{
    id: string;
  }>();

  const [order, setOrder] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const [labelModalVisible, setLabelModalVisible] =
    useState(false);

  const [labelsPerSheet, setLabelsPerSheet] =
    useState("3");

  const [paperWidth, setPaperWidth] =
    useState<ThermalPaperWidth>(58);

  const [waModalVisible, setWaModalVisible] =
    useState(false);

  const [printerModalVisible, setPrinterModalVisible] =
    useState(false);
  const [preservePrinterErrorOnOpen, setPreservePrinterErrorOnOpen] =
    useState(false);

  const [printedCount, setPrintedCount] = useState(0);
  const [isPrintingLabel, setIsPrintingLabel] =
    useState(false);
  const [printingLabelNumber, setPrintingLabelNumber] =
    useState<number | null>(null);
  const [isReprintingLabel, setIsReprintingLabel] =
    useState(false);
  const [reprintedLabel, setReprintedLabel] = useState<
    number | null
  >(null);
  const [labelPrintError, setLabelPrintError] = useState<
    string | null
  >(null);

  const {
    connectedPrinter,
    savedPrinter,
    isNativeSupported,
    printReceipt,
  } = useThermalPrinter();

  const isMountedRef = useRef(true);
  const isPrintingLabelRef = useRef(false);
  const printedCountRef = useRef(0);
  const hasLoggedLabelSessionRef = useRef(false);
  const returnToLabelModalRef = useRef(false);
  const pendingLabelResumeRef = useRef<
    (() => void) | null
  >(null);
  const modalTransitionTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const reprintFeedbackTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const printSingleLabelRef = useRef<
    (
      labelIndex: number,
      isReprint: boolean,
      fromResume?: boolean,
    ) => Promise<void>
  >(async () => {});

  const clearModalTransitionTimer = useCallback(() => {
    if (modalTransitionTimerRef.current !== null) {
      clearTimeout(modalTransitionTimerRef.current);
      modalTransitionTimerRef.current = null;
    }
  }, []);

  const clearReprintFeedbackTimer = useCallback(() => {
    if (reprintFeedbackTimerRef.current !== null) {
      clearTimeout(reprintFeedbackTimerRef.current);
      reprintFeedbackTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      isPrintingLabelRef.current = false;
      pendingLabelResumeRef.current = null;
      returnToLabelModalRef.current = false;
      clearModalTransitionTimer();
      clearReprintFeedbackTimer();
    };
  }, [clearModalTransitionTimer, clearReprintFeedbackTimer]);

  // ===================================================
  // AUTO DETECT PAPER WIDTH
  // ===================================================

  useEffect(() => {
    const detectedWidth = Number(
      order?.paper_width ||
        order?.printer_paper_width ||
        order?.thermal_width ||
        0,
    );

    if (
      detectedWidth === 58 ||
      detectedWidth === 88
    ) {
      setPaperWidth(detectedWidth);
    }
  }, [order]);

  // ===================================================
  // LOAD ORDER
  // ===================================================

  const load = useCallback(async () => {
    if (!id) {
      if (isMountedRef.current) {
        setLoading(false);
      }
      return;
    }

    try {
      if (isMountedRef.current) {
        setLoading(true);
      }

      const data = await getOrderById(
        Number(id),
      );

      if (isMountedRef.current) {
        setOrder(data);
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        Alert.alert(
          "Gagal memuat pesanan",
          err?.message || "Terjadi kesalahan.",
        );
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // ===================================================
  // SIBLING PRINTER MODAL HANDOFF (NO NESTED MODAL)
  // ===================================================

  const openPrinterSelectorFromLabel = useCallback(
    (resumePrint?: (() => void) | null, preserveError = false) => {
      if (!isMountedRef.current) return;
      clearModalTransitionTimer();
      pendingLabelResumeRef.current = resumePrint ?? null;
      returnToLabelModalRef.current = true;
      setPreservePrinterErrorOnOpen(preserveError);
      setLabelModalVisible(false);

      const delayMs = Platform.OS === "ios" ? 250 : 0;
      if (delayMs > 0) {
        modalTransitionTimerRef.current = setTimeout(() => {
          modalTransitionTimerRef.current = null;
          if (isMountedRef.current) {
            setPrinterModalVisible(true);
          }
        }, delayMs);
      } else {
        setPrinterModalVisible(true);
      }
    },
    [clearModalTransitionTimer],
  );

  const handleOpenMainPrinterModal = useCallback(() => {
    clearModalTransitionTimer();
    pendingLabelResumeRef.current = null;
    returnToLabelModalRef.current = false;
    setPreservePrinterErrorOnOpen(false);
    setPrinterModalVisible(true);
  }, [clearModalTransitionTimer]);

  const handleClosePrinterModal = useCallback(() => {
    clearModalTransitionTimer();
    pendingLabelResumeRef.current = null;
    const shouldReopenLabel = returnToLabelModalRef.current;
    returnToLabelModalRef.current = false;
    setPrinterModalVisible(false);
    setPreservePrinterErrorOnOpen(false);

    if (!shouldReopenLabel) return;

    const delayMs = Platform.OS === "ios" ? 250 : 0;
    if (delayMs > 0) {
      modalTransitionTimerRef.current = setTimeout(() => {
        modalTransitionTimerRef.current = null;
        if (isMountedRef.current) {
          setLabelModalVisible(true);
        }
      }, delayMs);
    } else {
      setLabelModalVisible(true);
    }
  }, [clearModalTransitionTimer]);

  const handlePrinterConnected = useCallback(() => {
    clearModalTransitionTimer();
    const resume = pendingLabelResumeRef.current;
    pendingLabelResumeRef.current = null;
    const shouldReopenLabel = returnToLabelModalRef.current;
    returnToLabelModalRef.current = false;
    setPrinterModalVisible(false);
    setPreservePrinterErrorOnOpen(false);

    const reopenAndResume = () => {
      if (!isMountedRef.current) return;
      if (shouldReopenLabel) {
        setLabelModalVisible(true);
      }
      resume?.();
    };

    const delayMs = Platform.OS === "ios" ? 250 : 0;
    if (delayMs > 0) {
      modalTransitionTimerRef.current = setTimeout(() => {
        modalTransitionTimerRef.current = null;
        reopenAndResume();
      }, delayMs);
    } else {
      reopenAndResume();
    }
  }, [clearModalTransitionTimer]);

  // ===================================================
  // PRINT RECEIPT
  // ===================================================

  const handlePrintReceipt = async () => {
    if (!order) return;
    await PrintService.printReceipt(order);
  };

  // ===================================================
  // PRINT LABEL (SILENT 1-BY-1 THERMAL)
  // ===================================================

  const getResolvedLabelCount = useCallback((): number => {
    const parsed = Number(labelsPerSheet);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return 1;
    }
    return Math.min(MAX_LABEL_COUNT, Math.floor(parsed));
  }, [labelsPerSheet]);

  const triggerReprintFeedback = useCallback(
    (labelIndex: number) => {
      clearReprintFeedbackTimer();
      if (!isMountedRef.current) return;
      setReprintedLabel(labelIndex);
      reprintFeedbackTimerRef.current = setTimeout(() => {
        reprintFeedbackTimerRef.current = null;
        if (isMountedRef.current) {
          setReprintedLabel(null);
        }
      }, 2500);
    },
    [clearReprintFeedbackTimer],
  );

  const handleOpenLabelModal = useCallback(() => {
    clearReprintFeedbackTimer();
    clearModalTransitionTimer();
    pendingLabelResumeRef.current = null;
    returnToLabelModalRef.current = false;
    hasLoggedLabelSessionRef.current = false;
    isPrintingLabelRef.current = false;
    printedCountRef.current = 0;
    setPrintedCount(0);
    setIsPrintingLabel(false);
    setPrintingLabelNumber(null);
    setIsReprintingLabel(false);
    setReprintedLabel(null);
    setLabelPrintError(null);
    if (!labelsPerSheet.trim() || Number(labelsPerSheet) < 1) {
      setLabelsPerSheet("3");
    }
    setLabelModalVisible(true);
  }, [
    clearModalTransitionTimer,
    clearReprintFeedbackTimer,
    labelsPerSheet,
  ]);

  const handleChangeLabelsPerSheet = useCallback(
    (val: string) => {
      if (printedCountRef.current > 0) return;
      setLabelsPerSheet(val);
      printedCountRef.current = 0;
      setPrintedCount(0);
      setLabelPrintError(null);
    },
    [],
  );

  const handleCloseLabelModal = useCallback(async () => {
    if (isPrintingLabelRef.current || isPrintingLabel) return;
    clearReprintFeedbackTimer();
    clearModalTransitionTimer();
    pendingLabelResumeRef.current = null;
    returnToLabelModalRef.current = false;

    const countToLog = printedCountRef.current;
    const shouldLogPartial =
      Boolean(order?.id) &&
      countToLog > 0 &&
      !hasLoggedLabelSessionRef.current;

    if (shouldLogPartial) {
      hasLoggedLabelSessionRef.current = true;
    }

    printedCountRef.current = 0;
    setPrintedCount(0);
    setReprintedLabel(null);
    setLabelPrintError(null);
    setLabelModalVisible(false);

    if (shouldLogPartial && order?.id) {
      await PrintService.recordLabelPrintLog(
        order.id,
        countToLog,
      );
      if (isMountedRef.current) {
        await load();
      }
    }
  }, [
    clearModalTransitionTimer,
    clearReprintFeedbackTimer,
    isPrintingLabel,
    load,
    order?.id,
  ]);

  const printSingleThermalLabel = useCallback(
    async (
      labelIndex: number,
      isReprint: boolean,
      fromResume = false,
    ) => {
      if (!order || isPrintingLabelRef.current) return;

      const totalLabels = getResolvedLabelCount();
      setLabelsPerSheet(String(totalLabels));
      const targetIndex = Math.min(
        totalLabels,
        Math.max(1, labelIndex),
      );

      // Fallback Expo Go / Web: cetak lewat expo-print (sudah mencatat print_logs sendiri)
      if (!isNativeSupported) {
        isPrintingLabelRef.current = true;
        setIsPrintingLabel(true);
        setPrintingLabelNumber(targetIndex);
        setIsReprintingLabel(isReprint);
        setLabelPrintError(null);
        clearReprintFeedbackTimer();
        setReprintedLabel(null);

        try {
          await PrintService.printLabel(order, totalLabels, {
            labelsPerSheet: totalLabels,
            paperWidth,
            paperWidthMm: paperWidth,
            autoPaperSize: true,
            showLogo: true,
            layout: "thermal-sheet",
          });

          if (!isMountedRef.current) return;

          // PrintService.printLabel sudah mencatat print_logs -> jangan log dua kali
          hasLoggedLabelSessionRef.current = true;
          printedCountRef.current = totalLabels;
          setPrintedCount(totalLabels);

          if (isReprint) {
            triggerReprintFeedback(targetIndex);
          }

          await load();
        } catch (err: any) {
          if (isMountedRef.current) {
            setLabelPrintError(
              err?.message || "Printer tidak siap.",
            );
          }
        } finally {
          isPrintingLabelRef.current = false;
          if (isMountedRef.current) {
            setIsPrintingLabel(false);
            setPrintingLabelNumber(null);
            setIsReprintingLabel(false);
          }
        }
        return;
      }

      // Native BLE: jika belum ada printer terhubung/tersimpan, buka modal pilih printer lalu lanjut otomatis
      if (!fromResume && !connectedPrinter && !savedPrinter) {
        openPrinterSelectorFromLabel(() => {
          void printSingleLabelRef.current(
            targetIndex,
            isReprint,
            true,
          );
        });
        return;
      }

      isPrintingLabelRef.current = true;
      setIsPrintingLabel(true);
      setPrintingLabelNumber(targetIndex);
      setIsReprintingLabel(isReprint);
      setLabelPrintError(null);
      clearReprintFeedbackTimer();
      setReprintedLabel(null);

      try {
        const payload =
          await PrintService.buildThermalLabelPayload(
            order,
            targetIndex,
            totalLabels,
            paperWidth,
          );

        if (!isMountedRef.current) return;

        const formatted = formatSingleThermalLabel(payload);
        const ok = await printReceipt(formatted, {
          printerOptions: { cut: true, beep: false },
        });

        if (!isMountedRef.current) return;

        if (!ok) {
          if (!fromResume) {
            isPrintingLabelRef.current = false;
            setIsPrintingLabel(false);
            setPrintingLabelNumber(null);
            setIsReprintingLabel(false);
            openPrinterSelectorFromLabel(() => {
              void printSingleLabelRef.current(
                targetIndex,
                isReprint,
                true,
              );
            }, true);
            return;
          }

          setLabelPrintError(
            getThermalPrinterState().errorMessage ||
              "Gagal mencetak label ke printer Bluetooth. Pastikan printer menyala dan kertas terpasang.",
          );
          return;
        }

        // Berhasil dicetak secara silent tanpa Alert.alert!
        if (isReprint) {
          triggerReprintFeedback(targetIndex);
        } else {
          printedCountRef.current = targetIndex;
          setPrintedCount(targetIndex);

          if (
            targetIndex >= totalLabels &&
            !hasLoggedLabelSessionRef.current
          ) {
            hasLoggedLabelSessionRef.current = true;
            await PrintService.recordLabelPrintLog(
              order.id,
              totalLabels,
            );
            if (isMountedRef.current) {
              await load();
            }
          }
        }
      } catch (err: any) {
        if (isMountedRef.current) {
          setLabelPrintError(
            err?.message || "Gagal mencetak label.",
          );
        }
      } finally {
        isPrintingLabelRef.current = false;
        if (isMountedRef.current) {
          setIsPrintingLabel(false);
          setPrintingLabelNumber(null);
          setIsReprintingLabel(false);
        }
      }
    },
    [
      clearReprintFeedbackTimer,
      connectedPrinter,
      getResolvedLabelCount,
      isNativeSupported,
      load,
      openPrinterSelectorFromLabel,
      order,
      paperWidth,
      printReceipt,
      savedPrinter,
      triggerReprintFeedback,
    ],
  );

  useEffect(() => {
    printSingleLabelRef.current = printSingleThermalLabel;
  }, [printSingleThermalLabel]);

  const handlePrintNextLabel = useCallback(() => {
    const totalLabels = getResolvedLabelCount();
    const nextIndex = Math.min(
      totalLabels,
      printedCountRef.current + 1,
    );
    void printSingleThermalLabel(nextIndex, false, false);
  }, [getResolvedLabelCount, printSingleThermalLabel]);

  const handleReprintLabel = useCallback(
    (labelIndex: number) => {
      void printSingleThermalLabel(labelIndex, true, false);
    },
    [printSingleThermalLabel],
  );

  // ===================================================
  // PRINT MEMBER CARD
  // ===================================================

  const handlePrintMemberCard = async (
    subscriptionId: number,
  ) => {
    try {
      await PrintService.printMemberCard(
        subscriptionId,
      );

      await load();

      Alert.alert(
        "Berhasil",
        "Kartu langganan member berhasil dicetak.",
      );
    } catch (err: any) {
      Alert.alert(
        "Gagal mencetak kartu",
        err?.message || "Printer tidak siap.",
      );
    }
  };

  // ===================================================
  // SEND WHATSAPP INVOICE
  // ===================================================

  const handleSendWAInvoice = async () => {
    if (!order) return;

    try {
      setWaModalVisible(false);

      await InvoiceService.send(order);

      await load();
    } catch (err: any) {
      Alert.alert(
        "Gagal kirim WA",
        err?.message || "Periksa nomor WhatsApp.",
      );
    }
  };

  // ===================================================
  // SEND WHATSAPP READY
  // ===================================================

  const handleSendWAReady = async () => {
    if (!order?.customer_phone) {
      Alert.alert(
        "Nomor telepon pelanggan belum tersedia",
      );

      return;
    }

    const message = `
Halo Kak *${order.customer_name}* 👋

Cucian Anda di Laundrify sudah *SELESAI* dan *SIAP DIAMBIL*. 🎉

No. Order : *${order.order_number}*
Total     : ${money(order.total)}
Status    : *${
      order.payment_status === "paid"
        ? "LUNAS ✓"
        : `Sisa ${money(order.remaining)}`
    }*

Terima kasih! 🙏
    `.trim();

    try {
      setWaModalVisible(false);

      await WhatsAppService.open(
        order.customer_phone,
        message,
        {
          orderId: order.id,
          customerId: order.customer_id,
          messageType: "info",
        },
      );

      await load();
    } catch (err: any) {
      Alert.alert(
        "Gagal kirim WA",
        err?.message || "Terjadi kesalahan.",
      );
    }
  };

  // ===================================================
  // CHANGE ORDER STATUS
  // ===================================================

  const handleChangeStatus = async (
    newStatus: OrderStatus,
  ) => {
    if (!order) return;

    Alert.alert(
      "Ubah Status Pesanan?",
      `Status diubah menjadi "${
        ORDER_STATUS_LABELS[newStatus] ||
        newStatus
      }".`,
      [
        {
          text: "Batal",
          style: "cancel",
        },
        {
          text: "Ya, Ubah",
          onPress: async () => {
            try {
              await updateOrderStatus(
                order.id,
                newStatus,
              );

              await load();

              if (
                newStatus === "ready" &&
                order.customer_phone
              ) {
                Alert.alert(
                  "Status Siap Diambil!",
                  "Kirim pemberitahuan WhatsApp ke pelanggan sekarang?",
                  [
                    {
                      text: "Nanti Saja",
                      style: "cancel",
                    },
                    {
                      text: "Kirim WhatsApp",
                      onPress: () =>
                        handleSendWAReady(),
                    },
                  ],
                );
              }
            } catch (err: any) {
              Alert.alert(
                "Gagal ubah status",
                err?.message || "Terjadi kesalahan.",
              );
            }
          },
        },
      ],
    );
  };

  // ===================================================
  // DELETE ORDER
  // ===================================================

  const handleDelete = () => {
    if (!order) return;

    Alert.alert(
      "Hapus Pesanan?",
      `Hapus pesanan ${order.order_number}?`,
      [
        {
          text: "Batal",
          style: "cancel",
        },
        {
          text: "Hapus",
          style: "destructive",
          onPress: async () => {
            try {
              await deleteOrder(order.id);

              router.replace("/orders");
            } catch (err: any) {
              Alert.alert(
                "Gagal menghapus",
                err?.message || "Terjadi kesalahan.",
              );
            }
          },
        },
      ],
    );
  };

  // ===================================================
  // LOADING
  // ===================================================

  if (loading && !order) {
    return (
      <Page
        title="Detail Pesanan"
        subtitle="Memuat data..."
      >
        <View style={s.loadingContainer}>
          <ActivityIndicator
            size="large"
            color={UI.primary}
          />
        </View>
      </Page>
    );
  }

  // ===================================================
  // EMPTY ORDER
  // ===================================================

  if (!order) {
    return (
      <Page
        title="Detail Pesanan"
        subtitle="Tidak ditemukan"
      >
        <Card>
          <Text style={s.emptyText}>
            Data pesanan tidak tersedia.
          </Text>

          <Button
            title="Kembali"
            secondary
            onPress={() =>
              router.replace("/orders")
            }
          />
        </Card>
      </Page>
    );
  }

  // ===================================================
  // ORDER DATA
  // ===================================================

  const badge =
    ORDER_STATUS_BADGE[order.status] || {
      bg: UI.inset,
      text: UI.text,
    };

  const isPaid =
    order.payment_status === "paid" ||
    Number(order.remaining) <= 0;

  const nextStatus =
    NEXT_STATUS[order.status];

  // ===================================================
  // RENDER
  // ===================================================

  return (
    <Page
      title="Detail Pesanan"
      subtitle={order.order_number}
    >
      {/* ============================================= */}
      {/* ORDER IDENTITY */}
      {/* ============================================= */}

      <View style={s.card}>
        <View style={s.topRow}>
          <View style={{ flex: 1 }}>
            <Text style={s.orderNumber}>
              {order.order_number}
            </Text>

            <Text style={s.muted}>
              {order.order_date}
            </Text>
          </View>

          <View
            style={[
              s.statusBadge,
              {
                backgroundColor: badge.bg,
              },
            ]}
          >
            <Text
              style={[
                s.statusBadgeText,
                {
                  color: badge.text,
                },
              ]}
            >
              {ORDER_STATUS_LABELS[order.status] ||
                order.status}
            </Text>
          </View>
        </View>

        <View style={s.divider} />

        <View style={s.customerRow}>
          <View style={s.avatar}>
            <User
              size={20}
              color={UI.primary}
            />
          </View>

          <View style={{ flex: 1 }}>
            <Text style={s.customerName}>
              {order.customer_name}
            </Text>

            <Text style={s.muted}>
              {order.customer_phone ||
                "Tanpa nomor telepon"}
            </Text>
          </View>
        </View>

        {order.estimated_completion && (
          <View style={s.metaRow}>
            <Clock
              size={14}
              color={UI.muted}
            />

            <Text style={s.muted}>
              Estimasi Selesai:{" "}
              {order.estimated_completion}
            </Text>
          </View>
        )}

        {order.completed_at && (
          <View style={s.metaRow}>
            <Check
              size={14}
              color={UI.green}
            />

            <Text
              style={[
                s.muted,
                { color: UI.green },
              ]}
            >
              Selesai Pada: {order.completed_at}
            </Text>
          </View>
        )}
      </View>

      {/* ============================================= */}
      {/* MAIN ACTIONS */}
      {/* ============================================= */}

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 8,
        }}
      >
        <Text style={[s.sectionHeader, { marginBottom: 0 }]}>
          AKSI PESANAN
        </Text>
        <PrinterStatusBadge
          onPress={handleOpenMainPrinterModal}
        />
      </View>

      <View style={s.actionGrid}>
        <PrintButton
          variant="card"
          label="Cetak Struk"
          showStatusBadge={false}
          buildReceipt={() =>
            PrintService.buildThermalReceiptPayload(order)
          }
          onFallbackHtmlPrint={handlePrintReceipt}
          onPrintSuccess={async (source) => {
            if (source === "thermal") {
              await PrintService.recordReceiptPrintLog(order.id);
            }
            await load();
          }}
        />

        <Pressable
          onPress={handleOpenLabelModal}
          style={s.actionCard}
        >
          <View
            style={[
              s.actionIcon,
              {
                backgroundColor: UI.amberLight,
              },
            ]}
          >
            <Tag
              size={20}
              color={UI.amber}
            />
          </View>

          <Text style={s.actionTitle}>
            Cetak Label
          </Text>
        </Pressable>

        <Pressable
          onPress={() =>
            setWaModalVisible(true)
          }
          style={s.actionCard}
        >
          <View
            style={[
              s.actionIcon,
              {
                backgroundColor: UI.greenLight,
              },
            ]}
          >
            <Send
              size={20}
              color={UI.green}
            />
          </View>

          <Text style={s.actionTitle}>
            Kirim WA
          </Text>
        </Pressable>
      </View>

      {/* ============================================= */}
      {/* MEMBER SUBSCRIPTION */}
      {/* ============================================= */}

      {order.created_subscription && (
        <View style={s.memberBanner}>
          <View style={{ flex: 1 }}>
            <View style={s.memberBannerHeading}>
              <Award
                size={18}
                color={UI.amber}
              />

              <Text style={s.memberBannerTitle}>
                LANGGANAN MEMBER DIBUAT
              </Text>
            </View>

            <Text style={s.memberBannerDesc}>
              {order.created_subscription.member_no}
              {" · "}
              {order.created_subscription.package_name}
            </Text>
          </View>

          <Pressable
            onPress={() =>
              handlePrintMemberCard(
                order.created_subscription.id,
              )
            }
            style={s.memberBannerBtn}
          >
            <Printer
              size={14}
              color={UI.white}
            />

            <Text style={s.memberBannerBtnText}>
              Cetak Kartu
            </Text>
          </Pressable>
        </View>
      )}

      {/* ============================================= */}
      {/* ORDER STATUS */}
      {/* ============================================= */}

      <Text style={s.sectionHeader}>
        STATUS PESANAN
      </Text>

      <View style={s.card}>
        {nextStatus ? (
          <Pressable
            onPress={() =>
              handleChangeStatus(nextStatus)
            }
            style={s.nextStatusBtn}
          >
            <Text style={s.nextStatusText}>
              {NEXT_STATUS_LABEL[order.status]}
            </Text>
          </Pressable>
        ) : (
          <View style={s.doneBox}>
            <Check
              size={18}
              color={UI.green}
            />

            <Text style={s.doneText}>
              Pesanan ini sudah selesai sepenuhnya.
            </Text>
          </View>
        )}

        <View style={s.chipsRow}>
          {(
            [
              "received",
              "processing",
              "ready",
              "completed",
            ] as OrderStatus[]
          ).map((status) => {
            const active =
              order.status === status;

            return (
              <Pressable
                key={status}
                onPress={() =>
                  handleChangeStatus(status)
                }
                disabled={active}
                style={[
                  s.chip,
                  active && s.chipActive,
                ]}
              >
                <Text
                  style={[
                    s.chipText,
                    active && {
                      color: UI.white,
                    },
                  ]}
                >
                  {ORDER_STATUS_LABELS[status]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* ============================================= */}
      {/* ITEMS AND PAYMENT */}
      {/* ============================================= */}

      <Text style={s.sectionHeader}>
        RINCIAN ITEM & PEMBAYARAN
      </Text>

      <View style={s.card}>
        {order.items?.map((item: any) => (
          <View
            key={item.id}
            style={s.itemRow}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.itemName}>
                {item.service_name}
              </Text>

              <Text style={s.muted}>
                {item.quantity} {item.unit} ×{" "}
                {money(item.price)}
              </Text>

              {item.paid_by_subscription_id && (
                <Text style={s.quotaTag}>
                  ✓ Potong Kuota Paket Member
                </Text>
              )}
            </View>

            <Text style={s.itemSubtotal}>
              {money(item.subtotal)}
            </Text>
          </View>
        ))}

        <View style={s.divider} />

        <View style={s.feeRow}>
          <Text style={s.muted}>
            Subtotal:
          </Text>

          <Text style={s.feeVal}>
            {money(order.subtotal)}
          </Text>
        </View>

        {order.member_discount > 0 && (
          <View style={s.feeRow}>
            <Text
              style={[
                s.muted,
                { color: UI.green },
              ]}
            >
              Potongan Member:
            </Text>

            <Text
              style={[
                s.feeVal,
                { color: UI.green },
              ]}
            >
              - {money(order.member_discount)}
            </Text>
          </View>
        )}

        {order.discount > 0 && (
          <View style={s.feeRow}>
            <Text
              style={[
                s.muted,
                { color: UI.red },
              ]}
            >
              Diskon Manual:
            </Text>

            <Text
              style={[
                s.feeVal,
                { color: UI.red },
              ]}
            >
              - {money(order.discount)}
            </Text>
          </View>
        )}

        <View style={s.feeRow}>
          <Text style={s.totalLabel}>
            TOTAL AKHIR:
          </Text>

          <Text style={s.totalVal}>
            {money(order.total)}
          </Text>
        </View>

        <View style={s.feeRow}>
          <Text style={s.muted}>
            Sudah Dibayar:
          </Text>

          <Text
            style={[
              s.feeVal,
              { color: UI.green },
            ]}
          >
            {money(order.paid)}
          </Text>
        </View>

        <View style={s.feeRow}>
          <Text style={s.muted}>
            Sisa Tagihan:
          </Text>

          <Text
            style={[
              s.feeVal,
              {
                color: isPaid
                  ? UI.green
                  : UI.red,
                fontWeight: "900",
              },
            ]}
          >
            {isPaid
              ? "LUNAS ✓"
              : money(order.remaining)}
          </Text>
        </View>

        {!isPaid && (
          <View style={{ marginTop: 12 }}>
            <Button
              title="+ Catat Pembayaran Tagihan"
              onPress={() =>
                router.push({
                  pathname: "/payments/create",
                  params: {
                    orderId: String(order.id),
                    remaining: String(
                      order.remaining,
                    ),
                  },
                })
              }
            />
          </View>
        )}
      </View>

      {/* ============================================= */}
      {/* DELETE ORDER */}
      {/* ============================================= */}

      <Pressable
        onPress={handleDelete}
        style={s.deleteBtn}
      >
        <Trash2
          size={16}
          color={UI.red}
        />

        <Text style={s.deleteText}>
          Hapus Pesanan
        </Text>
      </Pressable>

      {/* ============================================= */}
      {/* PRINT LABEL MODAL */}
      {/* ============================================= */}

      <PrintLabelModal
        visible={labelModalVisible}
        labelsPerSheet={labelsPerSheet}
        onChangeLabelsPerSheet={handleChangeLabelsPerSheet}
        paperWidth={paperWidth}
        onChangePaperWidth={setPaperWidth}
        onClose={() => void handleCloseLabelModal()}
        onPrintNext={handlePrintNextLabel}
        onReprintLabel={handleReprintLabel}
        onOpenPrinterSelector={() =>
          openPrinterSelectorFromLabel(null)
        }
        printedCount={printedCount}
        isPrintingLabel={isPrintingLabel}
        printingLabelNumber={printingLabelNumber}
        isReprintingLabel={isReprintingLabel}
        reprintedLabel={reprintedLabel}
        printError={labelPrintError}
        isNativeSupported={isNativeSupported}
        order={order}
        isPaid={isPaid}
      />

      {/* ============================================= */}
      {/* WHATSAPP MODAL */}
      {/* ============================================= */}

      <Modal
        visible={waModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() =>
          setWaModalVisible(false)
        }
      >
        <View style={s.modalBackdrop}>
          <View style={s.modalSheet}>
            <View style={s.modalHeader}>
              <View>
                <Text style={s.modalTitle}>
                  Kirim WhatsApp
                </Text>

                <Text style={s.modalSubtitle}>
                  Pilih pesan yang ingin dikirim.
                </Text>
              </View>

              <Pressable
                onPress={() =>
                  setWaModalVisible(false)
                }
              >
                <Text style={s.modalClose}>
                  Batal
                </Text>
              </Pressable>
            </View>

            <View style={s.waOptions}>
              <Pressable
                onPress={handleSendWAInvoice}
                style={s.waBtn}
              >
                <View
                  style={[
                    s.waIcon,
                    {
                      backgroundColor: UI.primaryLight,
                    },
                  ]}
                >
                  <FileText
                    size={20}
                    color={UI.primary}
                  />
                </View>

                <View style={{ flex: 1 }}>
                  <Text style={s.waTitle}>
                    Kirim Invoice Lengkap
                  </Text>

                  <Text style={s.muted}>
                    Rincian layanan & status pembayaran
                  </Text>
                </View>
              </Pressable>

              <Pressable
                onPress={handleSendWAReady}
                style={s.waBtn}
              >
                <View
                  style={[
                    s.waIcon,
                    {
                      backgroundColor: UI.greenLight,
                    },
                  ]}
                >
                  <Check
                    size={20}
                    color={UI.green}
                  />
                </View>

                <View style={{ flex: 1 }}>
                  <Text style={s.waTitle}>
                    Cucian Siap Diambil
                  </Text>

                  <Text style={s.muted}>
                    Notifikasi pengambilan pakaian
                  </Text>
                </View>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <PrinterSelectorModal
        visible={printerModalVisible}
        onClose={handleClosePrinterModal}
        onConnected={handlePrinterConnected}
        preserveErrorOnOpen={preservePrinterErrorOnOpen}
      />
    </Page>
  );
}

// =====================================================
// STYLES
// =====================================================

const s = StyleSheet.create({
  // GENERAL
  loadingContainer: {
    padding: 40,
    alignItems: "center",
  },

  emptyText: {
    color: UI.muted,
    fontSize: 12,
    marginBottom: 15,
  },

  sectionHeader: {
    fontSize: 11,
    fontWeight: "900",
    color: UI.muted,
    marginTop: 16,
    marginBottom: 8,
    letterSpacing: 0.5,
  },

  card: {
    backgroundColor: UI.white,
    borderWidth: 1,
    borderColor: UI.border,
    borderRadius: 8,
    padding: 14,
    marginBottom: 10,
  },

  divider: {
    height: 1,
    backgroundColor: UI.border,
    marginVertical: 12,
  },

  muted: {
    fontSize: 11,
    color: UI.muted,
  },

  // ORDER HEADER
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },

  orderNumber: {
    fontSize: 17,
    fontWeight: "900",
    color: UI.text,
  },

  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 5,
  },

  statusBadgeText: {
    fontSize: 10,
    fontWeight: "900",
  },

  customerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },

  avatar: {
    width: 38,
    height: 38,
    borderRadius: 6,
    backgroundColor: UI.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },

  customerName: {
    fontSize: 14,
    fontWeight: "800",
    color: UI.text,
  },

  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 8,
  },

  // ACTIONS
  actionGrid: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 10,
  },

  actionCard: {
    flex: 1,
    backgroundColor: UI.white,
    borderWidth: 1,
    borderColor: UI.border,
    borderRadius: 8,
    padding: 12,
    alignItems: "center",
  },

  actionIcon: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },

  actionTitle: {
    fontSize: 11,
    fontWeight: "900",
    color: UI.text,
  },

  // MEMBER
  memberBanner: {
    backgroundColor: UI.amberLight,
    borderWidth: 1,
    borderColor: "#FCD34D",
    borderRadius: 8,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 10,
  },

  memberBannerHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },

  memberBannerTitle: {
    fontSize: 11,
    fontWeight: "900",
    color: UI.amber,
  },

  memberBannerDesc: {
    fontSize: 10,
    color: "#78350F",
    marginTop: 2,
  },

  memberBannerBtn: {
    backgroundColor: UI.amber,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },

  memberBannerBtnText: {
    fontSize: 10,
    fontWeight: "800",
    color: UI.white,
  },

  // STATUS
  nextStatusBtn: {
    backgroundColor: UI.primary,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center",
    marginBottom: 10,
  },

  nextStatusText: {
    fontSize: 12,
    fontWeight: "900",
    color: UI.white,
  },

  doneBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    backgroundColor: UI.greenLight,
    borderRadius: 6,
    marginBottom: 10,
  },

  doneText: {
    fontSize: 11,
    fontWeight: "800",
    color: UI.green,
  },

  chipsRow: {
    flexDirection: "row",
    gap: 6,
    flexWrap: "wrap",
  },

  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.background,
  },

  chipActive: {
    backgroundColor: UI.primary,
    borderColor: UI.primary,
  },

  chipText: {
    fontSize: 10,
    fontWeight: "800",
    color: UI.muted,
  },

  // ITEMS AND PAYMENT
  itemRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },

  itemName: {
    fontSize: 12,
    fontWeight: "800",
    color: UI.text,
  },

  quotaTag: {
    fontSize: 9,
    fontWeight: "800",
    color: UI.green,
    marginTop: 2,
  },

  itemSubtotal: {
    fontSize: 12,
    fontWeight: "800",
    color: UI.text,
  },

  feeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 6,
  },

  feeVal: {
    fontSize: 11,
    fontWeight: "800",
    color: UI.text,
  },

  totalLabel: {
    fontSize: 13,
    fontWeight: "900",
    color: UI.text,
  },

  totalVal: {
    fontSize: 15,
    fontWeight: "900",
    color: UI.primary,
  },

  // DELETE
  deleteBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: UI.red,
    marginTop: 8,
  },

  deleteText: {
    color: UI.red,
    fontSize: 11,
    fontWeight: "800",
  },

  // MODAL
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },

  modalSheet: {
    backgroundColor: UI.white,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: 16,
    maxHeight: "92%",
  },

  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },

  modalTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: UI.text,
  },

  modalSubtitle: {
    fontSize: 11,
    color: UI.muted,
    marginTop: 3,
  },

  modalClose: {
    fontSize: 12,
    fontWeight: "800",
    color: UI.primary,
  },

  // LABEL CONTROLS
  controlLabel: {
    fontSize: 10,
    fontWeight: "900",
    color: UI.muted,
    marginBottom: 8,
    letterSpacing: 0.4,
  },

  presetRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 14,
  },

  presetBtn: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.background,
    alignItems: "center",
  },

  presetBtnActive: {
    backgroundColor: UI.primary,
    borderColor: UI.primary,
  },

  presetBtnText: {
    fontSize: 12,
    fontWeight: "900",
    color: UI.text,
  },

  presetBtnTextActive: {
    color: UI.white,
  },

  presetSubText: {
    fontSize: 9,
    fontWeight: "700",
    color: UI.muted,
    marginTop: 3,
  },

  presetSubTextActive: {
    color: "#DBEAFE",
  },

  // STEPPER
  copiesRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
    padding: 10,
    backgroundColor: UI.background,
    borderRadius: 6,
  },

  copiesLabel: {
    fontSize: 12,
    fontWeight: "800",
    color: UI.text,
  },

  copiesHint: {
    fontSize: 9,
    color: UI.muted,
    marginTop: 2,
  },

  stepper: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: UI.border,
    borderRadius: 6,
    backgroundColor: UI.white,
  },

  stepperBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },

  stepperInput: {
    width: 36,
    textAlign: "center",
    fontSize: 13,
    fontWeight: "bold",
    color: UI.text,
    padding: 0,
  },

  // PREVIEW
  previewHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },

  previewMeta: {
    fontSize: 9,
    fontWeight: "800",
    color: UI.primary,
  },

  paperPreviewCenter: {
    alignItems: "center",
    paddingVertical: 8,
    paddingHorizontal: 2,
  },

  paperSheetPreview: {
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 5,
    padding: 7,
    backgroundColor: "#E2E8F0",
  },

  paperWidth58: {
    width: "72%",
  },

  paperWidth88: {
    width: "100%",
  },

  paperTopBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 7,
  },

  paperTopTitle: {
    fontSize: 9,
    fontWeight: "900",
    color: "#334155",
  },

  paperTopBadge: {
    backgroundColor: "#0F172A",
    color: UI.white,
    fontSize: 8,
    fontWeight: "900",
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 3,
    overflow: "hidden",
  },

  sheetStack: {
    gap: 3,
  },

  cutLineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginVertical: 5,
  },

  cutDash: {
    flex: 1,
    borderBottomWidth: 1,
    borderStyle: "dashed",
    borderColor: "#64748B",
  },

  cutText: {
    fontSize: 7,
    fontWeight: "800",
    color: "#475569",
  },

  // REUSABLE LABEL
  labelContainer: {
    backgroundColor: UI.white,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 3,
  },

  labelContainer58: {
    padding: 6,
    gap: 4,
  },

  labelContainer88: {
    padding: 9,
    gap: 5,
  },

  labelHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 5,
  },

  // BRAND
  labelBrand: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },

  labelBrandText: {
    flex: 1,
  },

  labelLogo: {
    resizeMode: "contain",
  },

  labelLogo58: {
    width: 25,
    height: 25,
  },

  labelLogo88: {
    width: 34,
    height: 34,
  },

  labelBrandName: {
    fontSize: 10,
    fontWeight: "900",
    color: "#111827",
    letterSpacing: 0.2,
  },

  labelBrandSub: {
    fontSize: 7,
    color: "#64748B",
    fontWeight: "600",
    marginTop: 2,
  },

  labelNumber: {
    fontSize: 8,
    fontWeight: "800",
    color: "#334155",
    backgroundColor: "#F1F5F9",
    paddingHorizontal: 5,
    paddingVertical: 3,
    overflow: "hidden",
  },

  labelDivider: {
    height: 1,
    backgroundColor: "#CBD5E1",
    marginVertical: 2,
  },

  // LABEL INFORMATION
  labelInfo: {
    gap: 3,
  },

  labelInfoRow: {
    flexDirection: "row",
    alignItems: "flex-start",
  },

  labelInfoTitle: {
    width: 48,
    fontSize: 9,
    fontWeight: "700",
    color: "#64748B",
  },

  labelInfoTitle58: {
    width: 39,
    fontSize: 8,
  },

  labelInfoValue: {
    flex: 1,
    fontSize: 9,
    fontWeight: "600",
    color: "#111827",
  },

  labelInfoValue58: {
    fontSize: 8,
  },

  labelInfoBold: {
    fontWeight: "900",
  },

  // PAYMENT
  labelPayment: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 4,
  },

  labelPaymentTitle: {
    fontSize: 8,
    fontWeight: "800",
    color: "#64748B",
  },

  labelPaymentStatus: {
    flex: 1,
    fontSize: 8,
    fontWeight: "900",
    textAlign: "right",
  },

  // WHATSAPP
  waOptions: {
    gap: 10,
  },

  waBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.background,
  },

  waIcon: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },

  waTitle: {
    fontSize: 12,
    fontWeight: "800",
    color: UI.text,
  },

  // MODAL FOOTER
  modalFooter: {
    marginTop: 12,
    paddingTop: 8,
  },

  modalPrinterBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 14,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: UI.border,
  },

  changePrinterBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: UI.primaryLight,
  },

  changePrinterText: {
    fontSize: 11,
    fontWeight: "800",
    color: UI.primary,
  },

  presetChipBtn: {
    flex: 1,
    paddingVertical: 9,
    paddingHorizontal: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.background,
    alignItems: "center",
  },

  controlDisabled: {
    opacity: 0.5,
  },

  btnPressed: {
    opacity: 0.85,
  },

  progressBanner: {
    marginTop: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: UI.primaryLight,
    borderWidth: 1,
    borderColor: "#C7D7FE",
    gap: 7,
  },

  progressHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },

  progressTitle: {
    fontSize: 12,
    fontWeight: "900",
    color: UI.primary,
    flex: 1,
  },

  progressTrack: {
    height: 6,
    borderRadius: 999,
    backgroundColor: "#DBEAFE",
    overflow: "hidden",
  },

  progressFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: UI.primary,
  },

  progressHelper: {
    fontSize: 11,
    color: "#1E3A8A",
    lineHeight: 15,
    fontWeight: "600",
  },

  completeBanner: {
    marginTop: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: UI.greenLight,
    borderWidth: 1,
    borderColor: "#86EFAC",
    gap: 7,
  },

  completeTitle: {
    fontSize: 13,
    fontWeight: "900",
    color: UI.green,
    flex: 1,
  },

  progressTrackComplete: {
    height: 6,
    borderRadius: 999,
    backgroundColor: "#BBF7D0",
    overflow: "hidden",
  },

  progressFillComplete: {
    width: "100%",
    height: "100%",
    borderRadius: 999,
    backgroundColor: UI.green,
  },

  completeHelper: {
    fontSize: 11,
    color: "#166534",
    lineHeight: 15,
    fontWeight: "600",
  },

  reprintNotice: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: UI.greenLight,
  },

  reprintNoticeText: {
    fontSize: 11,
    fontWeight: "800",
    color: UI.green,
  },

  labelErrorBox: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
    padding: 10,
    borderRadius: 8,
    backgroundColor: UI.redLight,
  },

  labelErrorText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "700",
    color: UI.red,
    lineHeight: 15,
  },

  footerActionStack: {
    gap: 8,
  },

  footerSecondaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },

  labelPrimaryBtn: {
    backgroundColor: UI.primary,
    borderRadius: 10,
    paddingVertical: 13,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 48,
  },

  labelCompleteBtn: {
    backgroundColor: UI.green,
    borderRadius: 10,
    paddingVertical: 13,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 48,
  },

  labelPrimaryBtnText: {
    color: UI.white,
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.2,
  },

  labelSecondaryBtn: {
    backgroundColor: UI.primaryLight,
    borderWidth: 1,
    borderColor: "#C7D7FE",
    borderRadius: 9,
    paddingVertical: 10,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 40,
  },

  labelSecondaryBtnText: {
    color: UI.primary,
    fontSize: 12,
    fontWeight: "800",
  },

  labelGhostBtn: {
    backgroundColor: UI.background,
    borderWidth: 1,
    borderColor: UI.border,
    borderRadius: 9,
    paddingVertical: 10,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 40,
  },

  labelGhostBtnText: {
    color: UI.text,
    fontSize: 12,
    fontWeight: "800",
  },
});