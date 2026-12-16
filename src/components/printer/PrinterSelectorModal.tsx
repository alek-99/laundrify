import {
  AlertCircle,
  Bluetooth,
  CheckCircle2,
  Printer,
  RefreshCw,
  Settings,
  Unplug,
  X,
} from "lucide-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  getThermalPrinterState,
  useThermalPrinter,
  type ThermalPrinterDevice,
} from "@/hooks/useThermalPrinter";

export interface PrinterSelectorModalProps {
  visible: boolean;
  onClose: () => void;
  /** Dipanggil otomatis begitu printer berhasil terhubung (untuk lanjut one-tap print) */
  onConnected?: (printer: ThermalPrinterDevice) => void;
  /** Nama toko untuk ditampilkan di hasil Test Print */
  storeName?: string;
  /** Pertahankan pesan error terakhir saat modal terbuka (mis. setelah silent print gagal) */
  preserveErrorOnOpen?: boolean;
}

const COLORS = {
  primary: "#3159C9",
  primaryLight: "#E7EDFF",
  white: "#FFFFFF",
  bg: "#F6F8FC",
  text: "#202938",
  muted: "#6B7280",
  border: "#E2E8F0",
  green: "#15803D",
  greenLight: "#DCFCE7",
  red: "#DC2626",
  redLight: "#FEE2E2",
  amber: "#B45309",
  amberLight: "#FEF3C7",
};

export function PrinterSelectorModal({
  visible,
  onClose,
  onConnected,
  storeName,
  preserveErrorOnOpen = false,
}: PrinterSelectorModalProps) {
  const {
    devices,
    connectedPrinter,
    savedPrinter,
    isScanning,
    isConnecting,
    connectingAddress,
    isPrinting,
    isCheckingConnection,
    errorMessage,
    permissionDeniedPermanently,
    scanPrinters,
    connectPrinter,
    disconnectPrinter,
    printTestPage,
    clearError,
  } = useThermalPrinter();

  const [preservedError, setPreservedError] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const isVisibleRef = useRef(visible);
  const prevVisibleRef = useRef(false);
  const openSessionIdRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      isVisibleRef.current = false;
      openSessionIdRef.current += 1;
    };
  }, []);

  // Otomatis pindai perangkat saat modal dibuka (visible: false -> true)
  useEffect(() => {
    isVisibleRef.current = visible;
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;

    if (visible && !wasVisible) {
      openSessionIdRef.current += 1;
      if (preserveErrorOnOpen) {
        // Simpan pesan kegagalan terakhir agar tidak hilang saat scan otomatis berjalan
        setPreservedError(getThermalPrinterState().errorMessage);
      } else {
        setPreservedError(null);
        clearError();
      }
      void scanPrinters();
    } else if (!visible && wasVisible) {
      openSessionIdRef.current += 1;
      setPreservedError(null);
    }
  }, [visible, preserveErrorOnOpen, scanPrinters, clearError]);

  const canDismiss = !isConnecting && !isPrinting;

  const handleRequestClose = useCallback(() => {
    if (!canDismiss) return;
    onClose();
  }, [canDismiss, onClose]);

  const handleManualScan = useCallback(async () => {
    if (isScanning || isConnecting || isCheckingConnection) return;
    setPreservedError(null);
    clearError();
    await scanPrinters();
  }, [clearError, isCheckingConnection, isConnecting, isScanning, scanPrinters]);

  const handleSelectDevice = useCallback(
    async (device: ThermalPrinterDevice) => {
      if (isConnecting || isPrinting || isCheckingConnection) return;

      const sessionId = openSessionIdRef.current;
      setPreservedError(null);

      const ok = await connectPrinter(device);
      if (
        !isMountedRef.current ||
        !isVisibleRef.current ||
        sessionId !== openSessionIdRef.current
      ) {
        return;
      }

      if (ok) {
        onConnected?.(device);
      }
    },
    [connectPrinter, isCheckingConnection, isConnecting, isPrinting, onConnected],
  );

  const handleTestPrint = useCallback(async () => {
    if (
      !connectedPrinter ||
      isPrinting ||
      isConnecting ||
      isCheckingConnection
    ) {
      return;
    }

    const sessionId = openSessionIdRef.current;
    setPreservedError(null);

    const ok = await printTestPage(storeName);
    if (
      !isMountedRef.current ||
      !isVisibleRef.current ||
      sessionId !== openSessionIdRef.current
    ) {
      return;
    }

    if (ok) {
      Alert.alert(
        "Test Print Berhasil",
        "Struk uji coba telah dikirim ke printer thermal 58mm.",
      );
    }
  }, [
    connectedPrinter,
    isCheckingConnection,
    isConnecting,
    isPrinting,
    printTestPage,
    storeName,
  ]);

  const handleDisconnect = useCallback(async () => {
    if (isConnecting || isPrinting || isCheckingConnection) return;
    setPreservedError(null);
    await disconnectPrinter();
  }, [disconnectPrinter, isCheckingConnection, isConnecting, isPrinting]);

  const displayedError = errorMessage || preservedError;

  const renderDeviceItem = useCallback(
    ({ item }: { item: ThermalPrinterDevice }) => {
      const isCurrent =
        connectedPrinter?.inner_mac_address === item.inner_mac_address;
      const isSaved =
        !isCurrent &&
        savedPrinter?.inner_mac_address === item.inner_mac_address;
      const isRowConnecting =
        isConnecting && connectingAddress === item.inner_mac_address;

      return (
        <Pressable
          onPress={() => void handleSelectDevice(item)}
          disabled={isConnecting || isPrinting || isCheckingConnection}
          style={({ pressed }) => [
            styles.deviceRow,
            isCurrent && styles.deviceRowConnected,
            pressed && styles.deviceRowPressed,
          ]}
        >
          <View
            style={[
              styles.deviceIcon,
              isCurrent && styles.deviceIconConnected,
            ]}
          >
            <Bluetooth
              size={18}
              color={isCurrent ? COLORS.green : COLORS.primary}
            />
          </View>

          <View style={styles.deviceInfo}>
            <Text style={styles.deviceName} numberOfLines={1}>
              {item.device_name}
            </Text>
            <Text style={styles.deviceMac} numberOfLines={1}>
              {item.inner_mac_address}
            </Text>
            {isSaved ? (
              <Text style={styles.savedHint}>Terakhir digunakan</Text>
            ) : null}
          </View>

          {isRowConnecting ? (
            <ActivityIndicator size="small" color={COLORS.primary} />
          ) : isCurrent ? (
            <View style={styles.connectedPill}>
              <CheckCircle2 size={14} color={COLORS.green} />
              <Text style={styles.connectedPillText}>Terhubung</Text>
            </View>
          ) : (
            <Text style={styles.connectText}>Hubungkan</Text>
          )}
        </Pressable>
      );
    },
    [
      connectedPrinter?.inner_mac_address,
      savedPrinter?.inner_mac_address,
      isConnecting,
      connectingAddress,
      isPrinting,
      isCheckingConnection,
      handleSelectDevice,
    ],
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleRequestClose}
    >
      <View style={styles.backdrop}>
        <Pressable
          style={styles.backdropDismiss}
          onPress={handleRequestClose}
          disabled={!canDismiss}
        />

        <View style={styles.sheet}>
          {/* Header Modal */}
          <View style={styles.header}>
            <View style={styles.headerTitleWrap}>
              <View style={styles.headerIcon}>
                <Printer size={18} color={COLORS.primary} />
              </View>
              <View>
                <Text style={styles.title}>Printer Bluetooth 58mm</Text>
                <Text style={styles.subtitle}>
                  {connectedPrinter
                    ? `Terhubung: ${connectedPrinter.device_name}`
                    : "Pilih printer thermal yang sudah di-pair"}
                </Text>
              </View>
            </View>

            <Pressable
              onPress={handleRequestClose}
              disabled={!canDismiss}
              style={[styles.closeBtn, !canDismiss && styles.btnDisabled]}
              hitSlop={8}
              accessibilityLabel="Tutup modal printer"
            >
              <X size={20} color={COLORS.muted} />
            </Pressable>
          </View>

          {/* Pesan Error Ramah Kasir */}
          {displayedError ? (
            <View style={styles.errorBox}>
              <AlertCircle size={16} color={COLORS.red} />
              <View style={{ flex: 1 }}>
                <Text style={styles.errorText}>{displayedError}</Text>
                {permissionDeniedPermanently ? (
                  <Pressable
                    onPress={() => void Linking.openSettings()}
                    style={styles.settingsLinkBtn}
                  >
                    <Settings size={13} color={COLORS.red} />
                    <Text style={styles.settingsLinkText}>
                      Buka Pengaturan Aplikasi
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : null}

          {/* Bar Aksi: Refresh/Scan & Test Print */}
          <View style={styles.actionRow}>
            <Pressable
              onPress={() => void handleManualScan()}
              disabled={isScanning || isConnecting || isCheckingConnection}
              style={({ pressed }) => [
                styles.actionBtn,
                styles.scanBtn,
                (isScanning || isConnecting || isCheckingConnection) &&
                  styles.btnDisabled,
                pressed && styles.btnPressed,
              ]}
            >
              {isScanning ? (
                <ActivityIndicator size="small" color={COLORS.primary} />
              ) : (
                <RefreshCw size={15} color={COLORS.primary} />
              )}
              <Text style={styles.scanBtnText}>
                {isScanning ? "Memindai..." : "Refresh / Scan"}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => void handleTestPrint()}
              disabled={
                !connectedPrinter ||
                isPrinting ||
                isConnecting ||
                isCheckingConnection
              }
              style={({ pressed }) => [
                styles.actionBtn,
                styles.testBtn,
                (!connectedPrinter ||
                  isPrinting ||
                  isConnecting ||
                  isCheckingConnection) &&
                  styles.btnDisabled,
                pressed && styles.btnPressed,
              ]}
            >
              {isPrinting ? (
                <ActivityIndicator size="small" color={COLORS.white} />
              ) : (
                <Printer size={15} color={COLORS.white} />
              )}
              <Text style={styles.testBtnText}>
                {isPrinting ? "Mencetak..." : "Test Print"}
              </Text>
            </Pressable>
          </View>

          {/* Daftar Perangkat Bluetooth */}
          <FlatList
            data={devices}
            keyExtractor={(item) => item.inner_mac_address}
            renderItem={renderDeviceItem}
            contentContainerStyle={styles.listContent}
            style={styles.list}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                {isScanning ? (
                  <>
                    <ActivityIndicator size="small" color={COLORS.primary} />
                    <Text style={styles.emptyTitle}>
                      Mencari perangkat Bluetooth...
                    </Text>
                  </>
                ) : (
                  <>
                    <Bluetooth size={28} color={COLORS.muted} />
                    <Text style={styles.emptyTitle}>
                      Belum ada printer ditemukan
                    </Text>
                    <Text style={styles.emptyDesc}>
                      Nyalakan Bluetooth HP dan pastikan printer (mis. RPP02N)
                      sudah dipasangkan (paired) di menu Bluetooth Android.
                    </Text>
                  </>
                )}
              </View>
            }
          />

          {/* Footer Putuskan Koneksi */}
          {connectedPrinter ? (
            <Pressable
              onPress={() => void handleDisconnect()}
              disabled={isConnecting || isPrinting || isCheckingConnection}
              style={[
                styles.disconnectBtn,
                (isConnecting || isPrinting || isCheckingConnection) &&
                  styles.btnDisabled,
              ]}
            >
              <Unplug size={15} color={COLORS.red} />
              <Text style={styles.disconnectText}>
                Putuskan Koneksi ({connectedPrinter.device_name})
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.45)",
    justifyContent: "flex-end",
  },
  backdropDismiss: {
    flex: 1,
  },
  sheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 24,
    maxHeight: "80%",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  headerTitleWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  headerIcon: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: COLORS.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    fontSize: 16,
    fontWeight: "800",
    color: COLORS.text,
  },
  subtitle: {
    fontSize: 12,
    color: COLORS.muted,
    marginTop: 2,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: COLORS.bg,
    alignItems: "center",
    justifyContent: "center",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    backgroundColor: COLORS.redLight,
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  errorText: {
    fontSize: 12,
    color: COLORS.red,
    lineHeight: 17,
    fontWeight: "600",
  },
  settingsLinkBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 6,
  },
  settingsLinkText: {
    fontSize: 12,
    color: COLORS.red,
    fontWeight: "800",
    textDecorationLine: "underline",
  },
  actionRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 14,
  },
  actionBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 11,
    borderRadius: 12,
  },
  scanBtn: {
    backgroundColor: COLORS.primaryLight,
    borderWidth: 1,
    borderColor: "#C7D7FE",
  },
  scanBtnText: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: "700",
  },
  testBtn: {
    backgroundColor: COLORS.primary,
  },
  testBtnText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "700",
  },
  btnDisabled: {
    opacity: 0.5,
  },
  btnPressed: {
    opacity: 0.85,
  },
  list: {
    maxHeight: 300,
  },
  listContent: {
    gap: 8,
    paddingBottom: 6,
  },
  deviceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    padding: 12,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  deviceRowConnected: {
    borderColor: COLORS.green,
    backgroundColor: "#F0FDF4",
  },
  deviceRowPressed: {
    opacity: 0.8,
  },
  deviceIcon: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  deviceIconConnected: {
    backgroundColor: COLORS.greenLight,
  },
  deviceInfo: {
    flex: 1,
  },
  deviceName: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.text,
  },
  deviceMac: {
    fontSize: 11,
    color: COLORS.muted,
    marginTop: 2,
  },
  savedHint: {
    fontSize: 10,
    color: COLORS.primary,
    fontWeight: "700",
    marginTop: 2,
  },
  connectedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: COLORS.greenLight,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
  },
  connectedPillText: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.green,
  },
  connectText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.primary,
  },
  emptyBox: {
    alignItems: "center",
    paddingVertical: 28,
    paddingHorizontal: 16,
    gap: 8,
    backgroundColor: COLORS.bg,
    borderRadius: 14,
  },
  emptyTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.text,
    textAlign: "center",
  },
  emptyDesc: {
    fontSize: 12,
    color: COLORS.muted,
    textAlign: "center",
    lineHeight: 17,
  },
  disconnectBtn: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: 11,
    backgroundColor: COLORS.redLight,
  },
  disconnectText: {
    color: COLORS.red,
    fontSize: 12,
    fontWeight: "700",
  },
});
