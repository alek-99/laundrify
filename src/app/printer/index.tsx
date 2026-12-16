import {
  Activity,
  AlertCircle,
  Bluetooth,
  CheckCircle2,
  Clock,
  Info,
  Printer,
  RefreshCw,
  Settings,
  Trash2,
  Unplug,
  X,
} from "lucide-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { Page } from "@/components/ui";
import {
  useThermalPrinter,
  type ThermalPrinterDevice,
} from "@/hooks/useThermalPrinter";
import { getSetting } from "@/repositories/settings.repository";

const COLORS = {
  white: "#FFFFFF",
  soft: "#F8FAFC",
  primary: "#3159C9",
  primaryLight: "#EDF2FF",
  primaryBorder: "#C7D7FE",
  text: "#202B3C",
  secondary: "#667085",
  muted: "#98A2B3",
  border: "#E2E8F0",
  green: "#15803D",
  greenDot: "#16A34A",
  greenLight: "#DCFCE7",
  greenBg: "#F0FDF4",
  greenBorder: "#BBF7D0",
  amber: "#B45309",
  amberDot: "#D97706",
  amberLight: "#FEF3C7",
  amberBorder: "#FDE68A",
  red: "#DC2626",
  redLight: "#FEE2E2",
  redBorder: "#FECACA",
};

export default function PrinterScreen() {
  const {
    devices,
    connectedPrinter,
    savedPrinter,
    isScanning,
    isConnecting,
    connectingAddress,
    isPrinting,
    isCheckingConnection,
    lastCheckResult,
    errorMessage,
    permissionDeniedPermanently,
    isNativeSupported,
    scanPrinters,
    connectPrinter,
    disconnectPrinter,
    forgetSavedPrinter,
    checkConnectionStatus,
    printTestPage,
    clearError,
  } = useThermalPrinter();

  const [storeName, setStoreName] = useState<string | undefined>(undefined);
  const [testPrintDone, setTestPrintDone] = useState(false);

  const isMountedRef = useRef(true);
  const testPrintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (testPrintTimerRef.current) {
        clearTimeout(testPrintTimerRef.current);
        testPrintTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const [businessName, laundryName] = await Promise.all([
          getSetting("business_name"),
          getSetting("laundry_name"),
        ]);
        const resolvedName =
          businessName?.trim() || laundryName?.trim() || "LAUNDRIFY";
        if (active && isMountedRef.current) {
          setStoreName(resolvedName);
        }
      } catch {
        if (active && isMountedRef.current) {
          setStoreName("LAUNDRIFY");
        }
      }
    })();

    if (isNativeSupported) {
      void scanPrinters();
    }

    return () => {
      active = false;
    };
  }, [isNativeSupported, scanPrinters]);

  const handleCheckConnection = useCallback(async () => {
    if (isCheckingConnection || isConnecting || isPrinting) return;
    await checkConnectionStatus();
  }, [checkConnectionStatus, isCheckingConnection, isConnecting, isPrinting]);

  const handleScan = useCallback(async () => {
    if (isScanning || isConnecting || isCheckingConnection) return;
    clearError();
    await scanPrinters();
  }, [clearError, isCheckingConnection, isConnecting, isScanning, scanPrinters]);

  const handleSelectDevice = useCallback(
    async (device: ThermalPrinterDevice) => {
      if (isConnecting || isPrinting || isCheckingConnection) return;
      await connectPrinter(device);
    },
    [connectPrinter, isCheckingConnection, isConnecting, isPrinting],
  );

  const handleTestPrint = useCallback(async () => {
    if (isPrinting || isConnecting || isCheckingConnection) return;

    const ok = await printTestPage(storeName);
    if (!isMountedRef.current) return;

    if (ok) {
      setTestPrintDone(true);
      if (testPrintTimerRef.current) {
        clearTimeout(testPrintTimerRef.current);
      }
      testPrintTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) {
          setTestPrintDone(false);
        }
        testPrintTimerRef.current = null;
      }, 2500);
    }
  }, [
    isCheckingConnection,
    isConnecting,
    isPrinting,
    printTestPage,
    storeName,
  ]);

  const handleDisconnect = useCallback(async () => {
    if (isConnecting || isPrinting || isCheckingConnection) return;
    await disconnectPrinter();
  }, [disconnectPrinter, isCheckingConnection, isConnecting, isPrinting]);

  const handleForgetPrinter = useCallback(() => {
    if (isConnecting || isPrinting || isCheckingConnection) return;

    const targetName =
      savedPrinter?.device_name ||
      connectedPrinter?.device_name ||
      "printer tersimpan";

    Alert.alert(
      "Lupakan Printer?",
      `Hapus "${targetName}" sebagai printer default? Anda perlu memilih printer lagi sebelum cetak otomatis.`,
      [
        { text: "Batal", style: "cancel" },
        {
          text: "Lupakan",
          style: "destructive",
          onPress: () => {
            void forgetSavedPrinter();
          },
        },
      ],
    );
  }, [
    connectedPrinter?.device_name,
    forgetSavedPrinter,
    isCheckingConnection,
    isConnecting,
    isPrinting,
    savedPrinter?.device_name,
  ]);

  const isConnected = Boolean(connectedPrinter);
  const statusLabel = isConnected
    ? "Terhubung"
    : isConnecting
      ? "Menyambungkan"
      : "Terputus";

  const statusColors = isConnected
    ? {
        bg: COLORS.greenLight,
        dot: COLORS.greenDot,
        text: COLORS.green,
      }
    : isConnecting
      ? {
          bg: COLORS.amberLight,
          dot: COLORS.amberDot,
          text: COLORS.amber,
        }
      : {
          bg: COLORS.redLight,
          dot: COLORS.red,
          text: COLORS.red,
        };

  const displayPrinter = connectedPrinter ?? savedPrinter;
  const canTestPrint =
    Boolean(connectedPrinter || savedPrinter) &&
    !isPrinting &&
    !isConnecting &&
    !isCheckingConnection;

  return (
    <Page
      title="Printer"
      subtitle="Kelola printer thermal Bluetooth 58mm"
    >
      {/* CONNECTION STATUS CARD */}
      <View style={styles.card}>
        <View style={styles.statusCardHeader}>
          <View style={styles.statusTitleWrap}>
            <View
              style={[
                styles.iconTile,
                isConnected && styles.iconTileConnected,
              ]}
            >
              <Printer
                size={20}
                color={isConnected ? COLORS.green : COLORS.primary}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>Status Koneksi</Text>
              <Text style={styles.cardSubtitle}>
                Thermal Bluetooth 58mm · Cetak otomatis
              </Text>
            </View>
          </View>

          <View
            style={[
              styles.statusPill,
              { backgroundColor: statusColors.bg },
            ]}
          >
            <View
              style={[
                styles.statusDot,
                { backgroundColor: statusColors.dot },
              ]}
            />
            <Text
              style={[
                styles.statusPillText,
                { color: statusColors.text },
              ]}
            >
              {statusLabel}
            </Text>
          </View>
        </View>

        <View style={styles.divider} />

        {/* ACTIVE / SAVED PRINTER DETAILS */}
        <View style={styles.printerInfoBox}>
          {displayPrinter ? (
            <>
              <View style={styles.printerInfoTop}>
                <Text style={styles.printerInfoLabel}>
                  {connectedPrinter
                    ? "PRINTER AKTIF"
                    : "PRINTER TERSIMPAN"}
                </Text>
                <Text
                  style={[
                    styles.printerInfoTag,
                    connectedPrinter
                      ? styles.printerInfoTagActive
                      : styles.printerInfoTagSaved,
                  ]}
                >
                  {connectedPrinter
                    ? "Siap cetak langsung"
                    : "Auto-reconnect aktif"}
                </Text>
              </View>

              <Text style={styles.printerInfoName} numberOfLines={1}>
                {displayPrinter.device_name}
              </Text>
              <Text style={styles.printerInfoMac} numberOfLines={1}>
                MAC: {displayPrinter.inner_mac_address}
              </Text>
            </>
          ) : (
            <View style={styles.noPrinterWrap}>
              <Text style={styles.noPrinterTitle}>
                Belum ada printer terhubung
              </Text>
              <Text style={styles.noPrinterDesc}>
                Pilih perangkat Bluetooth dari daftar di bawah untuk
                menghubungkan dan menyimpan printer default.
              </Text>
            </View>
          )}
        </View>

        {/* LAST CONNECTION CHECK RESULT */}
        {lastCheckResult ? (
          <View
            style={[
              styles.checkResultBox,
              lastCheckResult.connected
                ? styles.checkResultOk
                : styles.checkResultWarn,
            ]}
          >
            {lastCheckResult.connected ? (
              <CheckCircle2 size={16} color={COLORS.green} />
            ) : (
              <AlertCircle size={16} color={COLORS.amber} />
            )}

            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.checkResultMessage,
                  {
                    color: lastCheckResult.connected
                      ? COLORS.green
                      : COLORS.amber,
                  },
                ]}
              >
                {lastCheckResult.message}
              </Text>

              <View style={styles.checkTimeRow}>
                <Clock
                  size={11}
                  color={
                    lastCheckResult.connected
                      ? COLORS.green
                      : COLORS.amber
                  }
                />
                <Text
                  style={[
                    styles.checkTimeText,
                    {
                      color: lastCheckResult.connected
                        ? COLORS.green
                        : COLORS.amber,
                    },
                  ]}
                >
                  Terakhir dicek: {lastCheckResult.checkedAt}
                </Text>
              </View>
            </View>
          </View>
        ) : null}

        {/* CHECK CONNECTION STATUS BUTTON */}
        <Pressable
          onPress={() => void handleCheckConnection()}
          disabled={
            isCheckingConnection ||
            isConnecting ||
            isPrinting ||
            isScanning
          }
          style={({ pressed }) => [
            styles.checkBtn,
            (isCheckingConnection ||
              isConnecting ||
              isPrinting ||
              isScanning) &&
              styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          {isCheckingConnection ? (
            <ActivityIndicator size="small" color={COLORS.white} />
          ) : (
            <Activity size={16} color={COLORS.white} />
          )}
          <Text style={styles.checkBtnText}>
            {isCheckingConnection
              ? "Memeriksa Koneksi..."
              : "Cek Status Koneksi"}
          </Text>
        </Pressable>
      </View>

      {/* NON-NATIVE ENVIRONMENT NOTICE */}
      {!isNativeSupported ? (
        <View style={styles.noticeBanner}>
          <Info size={16} color={COLORS.amber} />
          <Text style={styles.noticeText}>
            Mode Expo Go / Web terdeteksi. Koneksi printer Bluetooth
            thermal membutuhkan Development Build atau APK Android.
          </Text>
        </View>
      ) : null}

      {/* ERROR BANNER */}
      {errorMessage ? (
        <View style={styles.errorBanner}>
          <AlertCircle size={17} color={COLORS.red} />

          <View style={{ flex: 1 }}>
            <Text style={styles.errorText}>{errorMessage}</Text>

            {permissionDeniedPermanently ? (
              <Pressable
                onPress={() => void Linking.openSettings()}
                style={({ pressed }) => [
                  styles.openSettingsBtn,
                  pressed && styles.pressed,
                ]}
              >
                <Settings size={13} color={COLORS.red} />
                <Text style={styles.openSettingsText}>
                  Buka Pengaturan Aplikasi
                </Text>
              </Pressable>
            ) : null}
          </View>

          <Pressable
            onPress={clearError}
            hitSlop={8}
            accessibilityLabel="Tutup pesan error"
          >
            <X size={16} color={COLORS.red} />
          </Pressable>
        </View>
      ) : null}

      {/* QUICK ACTIONS */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Aksi Cepat</Text>
        <Text style={styles.sectionSubtitle}>
          Pindai perangkat Bluetooth atau uji hasil cetak kertas 58mm
        </Text>

        <View style={styles.actionRow}>
          <Pressable
            onPress={() => void handleScan()}
            disabled={isScanning || isConnecting || isCheckingConnection}
            style={({ pressed }) => [
              styles.actionBtn,
              styles.scanBtn,
              (isScanning || isConnecting || isCheckingConnection) &&
                styles.disabled,
              pressed && styles.pressed,
            ]}
          >
            {isScanning ? (
              <ActivityIndicator size="small" color={COLORS.primary} />
            ) : (
              <RefreshCw size={15} color={COLORS.primary} />
            )}
            <Text style={styles.scanBtnText} numberOfLines={1}>
              {isScanning ? "Memindai..." : "Scan / Refresh Perangkat"}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleTestPrint()}
            disabled={!canTestPrint}
            style={({ pressed }) => [
              styles.actionBtn,
              testPrintDone ? styles.testBtnSuccess : styles.testBtn,
              !canTestPrint && styles.disabled,
              pressed && styles.pressed,
            ]}
          >
            {isPrinting ? (
              <ActivityIndicator size="small" color={COLORS.white} />
            ) : testPrintDone ? (
              <CheckCircle2 size={15} color={COLORS.white} />
            ) : (
              <Printer size={15} color={COLORS.white} />
            )}
            <Text style={styles.testBtnText} numberOfLines={1}>
              {isPrinting
                ? "Mencetak..."
                : testPrintDone
                  ? "Tercetak ✓"
                  : "Test Print 58mm"}
            </Text>
          </Pressable>
        </View>

        {connectedPrinter || savedPrinter ? (
          <View style={styles.secondaryActionRow}>
            {connectedPrinter ? (
              <Pressable
                onPress={() => void handleDisconnect()}
                disabled={isConnecting || isPrinting || isCheckingConnection}
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  styles.disconnectBtn,
                  (isConnecting || isPrinting || isCheckingConnection) &&
                    styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <Unplug size={15} color={COLORS.red} />
                <Text style={styles.disconnectBtnText}>Putuskan</Text>
              </Pressable>
            ) : null}

            {savedPrinter ? (
              <Pressable
                onPress={handleForgetPrinter}
                disabled={isConnecting || isPrinting || isCheckingConnection}
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  styles.forgetBtn,
                  (isConnecting || isPrinting || isCheckingConnection) &&
                    styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <Trash2 size={15} color={COLORS.secondary} />
                <Text style={styles.forgetBtnText}>Lupakan Printer</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* PAIRED BLUETOOTH DEVICES LIST */}
      <View style={styles.card}>
        <View style={styles.listHeader}>
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle}>
              Perangkat Bluetooth Ter-pair
            </Text>
            <Text style={styles.sectionSubtitle}>
              Ketuk perangkat untuk menghubungkan & simpan sebagai default
            </Text>
          </View>

          <View style={styles.countBadge}>
            <Text style={styles.countBadgeText}>{devices.length}</Text>
          </View>
        </View>

        <View style={styles.divider} />

        {devices.length === 0 ? (
          <View style={styles.emptyBox}>
            {isScanning ? (
              <>
                <ActivityIndicator size="small" color={COLORS.primary} />
                <Text style={styles.emptyTitle}>
                  Mencari perangkat Bluetooth...
                </Text>
                <Text style={styles.emptyDesc}>
                  Pastikan Bluetooth HP aktif dan printer berada di dekat
                  perangkat.
                </Text>
              </>
            ) : (
              <>
                <View style={styles.emptyIcon}>
                  <Bluetooth size={22} color={COLORS.primary} />
                </View>
                <Text style={styles.emptyTitle}>
                  Belum ada perangkat ditemukan
                </Text>
                <Text style={styles.emptyDesc}>
                  Pastikan printer thermal 58mm (mis. RPP02N / EP58) sudah
                  di-pair di Pengaturan Bluetooth HP, lalu ketuk Scan /
                  Refresh Perangkat.
                </Text>
              </>
            )}
          </View>
        ) : (
          <View style={styles.deviceList}>
            {devices.map((item) => {
              const isCurrent =
                connectedPrinter?.inner_mac_address ===
                item.inner_mac_address;
              const isSaved =
                !isCurrent &&
                savedPrinter?.inner_mac_address ===
                  item.inner_mac_address;
              const isRowConnecting =
                isConnecting &&
                connectingAddress === item.inner_mac_address;

              return (
                <Pressable
                  key={item.inner_mac_address}
                  onPress={() => void handleSelectDevice(item)}
                  disabled={isConnecting || isPrinting || isCheckingConnection}
                  style={({ pressed }) => [
                    styles.deviceRow,
                    isCurrent && styles.deviceRowConnected,
                    (isConnecting || isPrinting || isCheckingConnection) &&
                      !isRowConnecting &&
                      styles.disabled,
                    pressed && styles.pressed,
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
                      <Text style={styles.savedLabel}>
                        Printer tersimpan (default)
                      </Text>
                    ) : null}
                  </View>

                  {isRowConnecting ? (
                    <ActivityIndicator
                      size="small"
                      color={COLORS.primary}
                    />
                  ) : isCurrent ? (
                    <View style={styles.connectedPill}>
                      <CheckCircle2 size={13} color={COLORS.green} />
                      <Text style={styles.connectedPillText}>
                        Terhubung
                      </Text>
                    </View>
                  ) : (
                    <Text style={styles.connectActionText}>
                      Hubungkan
                    </Text>
                  )}
                </Pressable>
              );
            })}
          </View>
        )}
      </View>

      {/* TIP CARD */}
      <View style={styles.tipCard}>
        <Info size={16} color={COLORS.primary} />
        <Text style={styles.tipText}>
          Setelah printer terhubung di sini, tombol &quot;Cetak Struk&quot;
          di halaman Pesanan akan mencetak langsung tanpa popup tambahan
          (silent print).
        </Text>
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    marginBottom: 14,
  },
  statusCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  statusTitleWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    flex: 1,
  },
  iconTile: {
    width: 42,
    height: 42,
    borderRadius: 11,
    backgroundColor: COLORS.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  iconTileConnected: {
    backgroundColor: COLORS.greenLight,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: "800",
    color: COLORS.text,
  },
  cardSubtitle: {
    fontSize: 11,
    color: COLORS.secondary,
    marginTop: 2,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  statusPillText: {
    fontSize: 11,
    fontWeight: "800",
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: 14,
  },
  printerInfoBox: {
    backgroundColor: COLORS.soft,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    marginBottom: 12,
  },
  printerInfoTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 6,
  },
  printerInfoLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: COLORS.muted,
    letterSpacing: 0.6,
  },
  printerInfoTag: {
    fontSize: 10,
    fontWeight: "700",
  },
  printerInfoTagActive: {
    color: COLORS.green,
  },
  printerInfoTagSaved: {
    color: COLORS.primary,
  },
  printerInfoName: {
    fontSize: 15,
    fontWeight: "800",
    color: COLORS.text,
  },
  printerInfoMac: {
    fontSize: 11,
    color: COLORS.secondary,
    marginTop: 3,
    fontWeight: "600",
  },
  noPrinterWrap: {
    gap: 4,
  },
  noPrinterTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.text,
  },
  noPrinterDesc: {
    fontSize: 11,
    color: COLORS.secondary,
    lineHeight: 16,
  },
  checkResultBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
    borderRadius: 10,
    borderWidth: 1,
    padding: 11,
    marginBottom: 12,
  },
  checkResultOk: {
    backgroundColor: COLORS.greenBg,
    borderColor: COLORS.greenBorder,
  },
  checkResultWarn: {
    backgroundColor: COLORS.amberLight,
    borderColor: COLORS.amberBorder,
  },
  checkResultMessage: {
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 17,
  },
  checkTimeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 4,
  },
  checkTimeText: {
    fontSize: 10,
    fontWeight: "600",
  },
  checkBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 11,
    minHeight: 45,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  checkBtnText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "800",
  },
  noticeBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
    backgroundColor: COLORS.amberLight,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.amberBorder,
    padding: 12,
    marginBottom: 14,
  },
  noticeText: {
    flex: 1,
    fontSize: 12,
    color: COLORS.amber,
    lineHeight: 17,
    fontWeight: "600",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
    backgroundColor: COLORS.redLight,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.redBorder,
    padding: 12,
    marginBottom: 14,
  },
  errorText: {
    fontSize: 12,
    color: COLORS.red,
    lineHeight: 17,
    fontWeight: "600",
  },
  openSettingsBtn: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.redBorder,
  },
  openSettingsText: {
    fontSize: 11,
    fontWeight: "800",
    color: COLORS.red,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: COLORS.text,
  },
  sectionSubtitle: {
    fontSize: 11,
    color: COLORS.secondary,
    marginTop: 3,
  },
  actionRow: {
    flexDirection: "row",
    gap: 9,
    marginTop: 13,
  },
  actionBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 11,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  scanBtn: {
    backgroundColor: COLORS.primaryLight,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  scanBtnText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.primary,
    flexShrink: 1,
  },
  testBtn: {
    backgroundColor: COLORS.primary,
  },
  testBtnSuccess: {
    backgroundColor: COLORS.green,
  },
  testBtnText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.white,
    flexShrink: 1,
  },
  secondaryActionRow: {
    flexDirection: "row",
    gap: 9,
    marginTop: 10,
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 41,
    borderRadius: 10,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  disconnectBtn: {
    backgroundColor: COLORS.redLight,
    borderWidth: 1,
    borderColor: COLORS.redBorder,
  },
  disconnectBtnText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.red,
  },
  forgetBtn: {
    backgroundColor: COLORS.soft,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  forgetBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.secondary,
  },
  listHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  countBadge: {
    minWidth: 28,
    height: 28,
    paddingHorizontal: 8,
    borderRadius: 999,
    backgroundColor: COLORS.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  countBadgeText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.primary,
  },
  deviceList: {
    gap: 9,
  },
  deviceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  deviceRowConnected: {
    borderColor: COLORS.green,
    backgroundColor: COLORS.greenBg,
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
    minWidth: 0,
  },
  deviceName: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.text,
  },
  deviceMac: {
    fontSize: 11,
    color: COLORS.secondary,
    marginTop: 2,
  },
  savedLabel: {
    fontSize: 10,
    color: COLORS.primary,
    fontWeight: "700",
    marginTop: 3,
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
    fontWeight: "800",
    color: COLORS.green,
  },
  connectActionText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.primary,
  },
  emptyBox: {
    alignItems: "center",
    paddingVertical: 26,
    paddingHorizontal: 14,
    gap: 8,
    backgroundColor: COLORS.soft,
    borderRadius: 12,
  },
  emptyIcon: {
    width: 46,
    height: 46,
    borderRadius: 12,
    backgroundColor: COLORS.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.text,
    textAlign: "center",
  },
  emptyDesc: {
    fontSize: 11,
    color: COLORS.secondary,
    textAlign: "center",
    lineHeight: 17,
  },
  tipCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
    backgroundColor: COLORS.primaryLight,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    padding: 12,
    marginBottom: 8,
  },
  tipText: {
    flex: 1,
    fontSize: 11,
    color: COLORS.primary,
    lineHeight: 17,
    fontWeight: "600",
  },
  disabled: {
    opacity: 0.55,
  },
  pressed: {
    opacity: 0.8,
  },
});
