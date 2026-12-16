import { Check, Printer } from "lucide-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import {
  getThermalPrinterState,
  useThermalPrinter,
  type ThermalPrinterDevice,
} from "@/hooks/useThermalPrinter";
import type {
  FormattedReceipt,
  ReceiptPayload,
} from "@/utils/receiptFormatter";
import { PrinterSelectorModal } from "./PrinterSelectorModal";

type ReceiptInput = ReceiptPayload | FormattedReceipt | string;

export interface PrinterStatusBadgeProps {
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

/**
 * Indikator visual status printer thermal untuk diletakkan di layar kasir.
 * Hijau: "Terhubung: <Nama Printer>", Kuning: "Menyambungkan...", Merah: "Printer Terputus".
 */
export function PrinterStatusBadge({
  onPress,
  style,
}: PrinterStatusBadgeProps) {
  const { connectedPrinter, isConnecting, isCheckingConnection, isPrinting } =
    useThermalPrinter();

  const isConnected = Boolean(connectedPrinter);
  const isTransitioning = isConnecting || isCheckingConnection;
  const label = isPrinting
    ? "Mencetak struk..."
    : isCheckingConnection
      ? "Memeriksa koneksi..."
      : isConnecting
        ? "Menyambungkan..."
        : isConnected
          ? `Terhubung: ${connectedPrinter?.device_name}`
          : "Printer Terputus";

  const dotColor = isTransitioning
    ? "#D97706"
    : isConnected
      ? "#16A34A"
      : "#DC2626";
  const bgColor = isTransitioning
    ? "#FEF3C7"
    : isConnected
      ? "#DCFCE7"
      : "#FEE2E2";
  const textColor = isTransitioning
    ? "#B45309"
    : isConnected
      ? "#15803D"
      : "#B91C1C";

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [
        styles.badge,
        { backgroundColor: bgColor },
        pressed && styles.pressed,
        style,
      ]}
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityLabel={`Status printer: ${label}`}
    >
      <View style={[styles.badgeDot, { backgroundColor: dotColor }]} />
      <Text style={[styles.badgeText, { color: textColor }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export interface PrintButtonProps {
  /** Data struk siap cetak (bisa berupa objek ReceiptPayload, FormattedReceipt, atau string) */
  receipt?: ReceiptInput;
  /** Builder opsional (mis. untuk fetch settings/order saat tombol ditekan) */
  buildReceipt?: () => Promise<ReceiptInput> | ReceiptInput;
  /** Teks tombol cetak (default: "Cetak Struk") */
  label?: string;
  /** Tampilkan badge status koneksi di atas tombol (default: true) */
  showStatusBadge?: boolean;
  /** Varian tampilan agar cocok untuk tombol penuh, kartu aksi, atau tombol ringkas */
  variant?: "primary" | "card" | "compact";
  /** Nama toko untuk Test Print di dalam modal */
  storeName?: string;
  /** Fallback opsional ke cetak HTML/PDF (expo-print) jika dijalankan di Expo Go / Web */
  onFallbackHtmlPrint?: () => Promise<void>;
  /** Nonaktifkan modal internal jika PrintButton berada di dalam <Modal> lain (hindari nested Modal) */
  disableInternalModal?: boolean;
  /** Dipanggil saat pengguna perlu memilih printer ketika modal internal dinonaktifkan */
  onRequirePrinterSelection?: (
    resumePrint: () => void,
    options?: { preserveErrorOnOpen?: boolean },
  ) => void;
  /** Status tercetak dari parent agar feedback "Tercetak ✓" tetap tampil meski modal sempat unmount/remount */
  externalJustPrinted?: boolean;
  onPrintSuccess?: (source: "thermal" | "fallback") => void;
  onPrintError?: (message: string) => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Tombol One-Tap Print untuk kasir:
 * - Jika printer sudah terhubung/tersimpan: langsung cetak dalam 1 ketukan.
 * - Jika belum ada printer: otomatis buka PrinterSelectorModal, lalu begitu
 *   berhasil terhubung langsung melanjutkan proses cetak struk secara otomatis.
 */
export function PrintButton({
  receipt,
  buildReceipt,
  label = "Cetak Struk",
  showStatusBadge = true,
  variant = "primary",
  storeName,
  onFallbackHtmlPrint,
  disableInternalModal = false,
  onRequirePrinterSelection,
  externalJustPrinted = false,
  onPrintSuccess,
  onPrintError,
  disabled = false,
  style,
}: PrintButtonProps) {
  const {
    connectedPrinter,
    savedPrinter,
    isConnecting,
    isCheckingConnection,
    isPrinting,
    isNativeSupported,
    printReceipt,
  } = useThermalPrinter();

  const [modalVisible, setModalVisible] = useState(false);
  const [preserveErrorOnModalOpen, setPreserveErrorOnModalOpen] =
    useState(false);
  const [justPrinted, setJustPrinted] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const isExecutingRef = useRef(false);
  const pendingPrintRef = useRef(false);
  const isMountedRef = useRef(true);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const executePrintRef = useRef<
    (options?: {
      fromExternalResume?: boolean;
      fromResume?: boolean;
    }) => Promise<void>
  >(async () => {});

  const clearFeedbackTimer = useCallback(() => {
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  }, []);

  const triggerPrintedFeedback = useCallback(() => {
    clearFeedbackTimer();
    if (!isMountedRef.current) return;
    setJustPrinted(true);
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null;
      if (isMountedRef.current) {
        setJustPrinted(false);
      }
    }, 2000);
  }, [clearFeedbackTimer]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      isExecutingRef.current = false;
      pendingPrintRef.current = false;
      clearFeedbackTimer();
    };
  }, [clearFeedbackTimer]);

  const requestPrinterSelection = useCallback(
    (shouldAutoPrint: boolean, preserveError = false) => {
      if (disableInternalModal) {
        if (onRequirePrinterSelection) {
          const resumePrint = shouldAutoPrint
            ? () => {
                void executePrintRef.current({
                  fromExternalResume: true,
                  fromResume: true,
                });
              }
            : () => {};
          onRequirePrinterSelection(resumePrint, {
            preserveErrorOnOpen: preserveError,
          });
        }
        return;
      }

      pendingPrintRef.current = shouldAutoPrint;
      setPreserveErrorOnModalOpen(preserveError);
      setModalVisible(true);
    },
    [disableInternalModal, onRequirePrinterSelection],
  );

  const executePrint = useCallback(
    async (options?: {
      fromExternalResume?: boolean;
      fromResume?: boolean;
    }) => {
      if (isExecutingRef.current) return;
      isExecutingRef.current = true;

      const fromExternalResume = options?.fromExternalResume === true;
      const fromResume = fromExternalResume || options?.fromResume === true;

      clearFeedbackTimer();
      if (isMountedRef.current) {
        setIsPreparing(true);
        setJustPrinted(false);
      }

      try {
        const payload = buildReceipt ? await buildReceipt() : receipt;
        if (!isMountedRef.current && !fromExternalResume) return;

        if (!payload) {
          const msg = "Data struk tidak tersedia untuk dicetak.";
          onPrintError?.(msg);
          Alert.alert("Gagal Cetak", msg);
          return;
        }

        const ok = await printReceipt(payload);
        if (!isMountedRef.current && !fromExternalResume) return;

        if (ok) {
          if (isMountedRef.current) {
            triggerPrintedFeedback();
          }
          onPrintSuccess?.("thermal");
          return;
        }

        if (fromResume) {
          const msg =
            getThermalPrinterState().errorMessage ||
            "Gagal mencetak struk ke printer Bluetooth. Pastikan printer menyala dan coba lagi.";
          onPrintError?.(msg);
          Alert.alert("Gagal Mencetak Struk", msg);
          return;
        }

        // Jika gagal karena belum ada printer atau reconnect gagal, buka modal pilih printer
        // sambil mempertahankan pesan error agar kasir dapat membaca penyebab kegagalan.
        requestPrinterSelection(true, true);
      } catch (err) {
        if (!isMountedRef.current && !fromExternalResume) return;
        const msg =
          err instanceof Error ? err.message : "Gagal menyiapkan data struk.";
        onPrintError?.(msg);
        Alert.alert("Gagal Mencetak Struk", msg);
      } finally {
        isExecutingRef.current = false;
        if (isMountedRef.current) {
          setIsPreparing(false);
        }
      }
    },
    [
      clearFeedbackTimer,
      buildReceipt,
      receipt,
      printReceipt,
      triggerPrintedFeedback,
      requestPrinterSelection,
      onPrintSuccess,
      onPrintError,
    ],
  );

  useEffect(() => {
    executePrintRef.current = executePrint;
  }, [executePrint]);

  const handlePress = useCallback(async () => {
    if (
      disabled ||
      isExecutingRef.current ||
      isPreparing ||
      isPrinting ||
      isConnecting ||
      isCheckingConnection
    ) {
      return;
    }

    // Jika berjalan di Expo Go / Web dan ada fallback HTML print (expo-print), gunakan fallback
    if (!isNativeSupported && onFallbackHtmlPrint) {
      isExecutingRef.current = true;
      setIsPreparing(true);
      clearFeedbackTimer();
      setJustPrinted(false);
      try {
        await onFallbackHtmlPrint();
        if (isMountedRef.current) {
          triggerPrintedFeedback();
          onPrintSuccess?.("fallback");
        }
      } catch (err) {
        if (!isMountedRef.current) return;
        const msg =
          err instanceof Error ? err.message : "Printer tidak siap.";
        onPrintError?.(msg);
        Alert.alert("Gagal Mencetak Struk", msg);
      } finally {
        isExecutingRef.current = false;
        if (isMountedRef.current) {
          setIsPreparing(false);
        }
      }
      return;
    }

    // Silent print: jika sudah ada printer terhubung atau tersimpan, langsung cetak tanpa modal
    if (connectedPrinter || savedPrinter) {
      await executePrint();
      return;
    }

    // Belum pernah terhubung ke printer mana pun -> buka modal lalu lanjut cetak otomatis
    requestPrinterSelection(true, false);
  }, [
    disabled,
    isPreparing,
    isPrinting,
    isConnecting,
    isCheckingConnection,
    isNativeSupported,
    onFallbackHtmlPrint,
    clearFeedbackTimer,
    triggerPrintedFeedback,
    connectedPrinter,
    savedPrinter,
    executePrint,
    requestPrinterSelection,
    onPrintSuccess,
    onPrintError,
  ]);

  const handlePrinterConnected = useCallback(
    (_printer: ThermalPrinterDevice) => {
      setModalVisible(false);
      setPreserveErrorOnModalOpen(false);
      if (pendingPrintRef.current) {
        pendingPrintRef.current = false;
        void executePrint({ fromResume: true });
      }
    },
    [executePrint],
  );

  const handleCloseModal = useCallback(() => {
    pendingPrintRef.current = false;
    setModalVisible(false);
    setPreserveErrorOnModalOpen(false);
    const latestError = getThermalPrinterState().errorMessage;
    if (latestError) {
      onPrintError?.(latestError);
    }
  }, [onPrintError]);

  const busy =
    isPreparing || isPrinting || isConnecting || isCheckingConnection;
  const showPrinted = (justPrinted || externalJustPrinted) && !busy;

  return (
    <View style={[variant === "card" ? styles.cardWrapper : styles.wrapper, style]}>
      {showStatusBadge && variant !== "card" ? (
        <PrinterStatusBadge
          onPress={
            disabled || busy
              ? undefined
              : () => requestPrinterSelection(false, false)
          }
          style={styles.badgeSpacing}
        />
      ) : null}

      {variant === "card" ? (
        <Pressable
          onPress={() => void handlePress()}
          onLongPress={
            disabled || busy
              ? undefined
              : () => requestPrinterSelection(false, false)
          }
          disabled={disabled || busy}
          style={({ pressed }) => [
            styles.actionCard,
            showPrinted && styles.actionCardSuccess,
            (disabled || busy) && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <View
            style={[
              styles.actionIcon,
              showPrinted && styles.actionIconSuccess,
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color="#3159C9" />
            ) : showPrinted ? (
              <Check size={20} color="#15803D" />
            ) : (
              <Printer size={20} color="#3159C9" />
            )}
          </View>
          <Text
            style={[
              styles.actionTitle,
              showPrinted && styles.actionTitleSuccess,
            ]}
          >
            {isPrinting
              ? "Mencetak..."
              : isConnecting
                ? "Menyambung..."
                : isPreparing
                  ? "Menyiapkan..."
                  : showPrinted
                    ? "Tercetak ✓"
                    : label}
          </Text>
          {showStatusBadge ? (
            <View style={styles.cardStatusRow}>
              <View
                style={[
                  styles.cardStatusDot,
                  {
                    backgroundColor: connectedPrinter
                      ? "#16A34A"
                      : isConnecting || isCheckingConnection
                        ? "#D97706"
                        : "#DC2626",
                  },
                ]}
              />
              <Text style={styles.cardStatusText} numberOfLines={1}>
                {connectedPrinter
                  ? connectedPrinter.device_name
                  : "Pilih Printer"}
              </Text>
            </View>
          ) : null}
        </Pressable>
      ) : (
        <Pressable
          onPress={() => void handlePress()}
          disabled={disabled || busy}
          style={({ pressed }) => [
            variant === "compact" ? styles.compactButton : styles.primaryButton,
            showPrinted && styles.buttonSuccess,
            (disabled || busy) && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : showPrinted ? (
            <Check size={16} color="#FFFFFF" />
          ) : (
            <Printer size={16} color="#FFFFFF" />
          )}
          <Text style={styles.primaryButtonText}>
            {isPrinting
              ? "MENCETAK..."
              : isConnecting
                ? "MENYAMBUNGKAN..."
                : isPreparing
                  ? "MENYIAPKAN..."
                  : showPrinted
                    ? "Tercetak ✓"
                    : label}
          </Text>
        </Pressable>
      )}

      {!disableInternalModal ? (
        <PrinterSelectorModal
          visible={modalVisible}
          onClose={handleCloseModal}
          onConnected={handlePrinterConnected}
          storeName={storeName}
          preserveErrorOnOpen={preserveErrorOnModalOpen}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: "100%",
  },
  cardWrapper: {
    flex: 1,
  },
  badgeSpacing: {
    alignSelf: "flex-start",
    marginBottom: 8,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "700",
    maxWidth: 220,
  },
  primaryButton: {
    backgroundColor: "#3159C9",
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 48,
  },
  compactButton: {
    backgroundColor: "#3159C9",
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  primaryButtonText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  buttonSuccess: {
    backgroundColor: "#15803D",
  },
  actionCard: {
    flex: 1,
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    paddingVertical: 14,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  actionCardSuccess: {
    backgroundColor: "#F0FDF4",
    borderColor: "#86EFAC",
  },
  actionIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: "#E7EDFF",
    alignItems: "center",
    justifyContent: "center",
  },
  actionIconSuccess: {
    backgroundColor: "#DCFCE7",
  },
  actionTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: "#202938",
    textAlign: "center",
  },
  actionTitleSuccess: {
    color: "#15803D",
  },
  cardStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
  },
  cardStatusDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
  },
  cardStatusText: {
    fontSize: 10,
    color: "#6B7280",
    fontWeight: "600",
  },
  disabled: {
    opacity: 0.6,
  },
  pressed: {
    opacity: 0.85,
  },
});
