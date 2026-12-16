import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { PermissionsAndroid, Platform, type Permission } from "react-native";

import {
  connectPrinter as nativeConnectPrinter,
  disconnectPrinter as nativeDisconnectPrinter,
  getBondedDevices as nativeGetBondedDevices,
  getConnectedPrinterAddress as nativeGetConnectedPrinterAddress,
  isBluetoothEnabled as nativeIsBluetoothEnabled,
  isBluetoothSupported as nativeIsBluetoothSupported,
  isPrinterConnected as nativeIsPrinterConnected,
  isThermalPrinterNativeAvailable,
  writeBase64 as nativeWriteBase64,
  writeImageBase64 as nativeWriteImageBase64,
  type NativeBondedDevice,
} from "../../modules/thermal-printer";
import {
  encodeEscPosReceiptBase64,
  formatTestReceipt,
  type EscPosEncodeOptions,
  type FormattedReceipt,
  type ReceiptPayload,
} from "@/utils/receiptFormatter";

const LAST_PRINTER_STORAGE_KEY = "@laundrify/last_thermal_printer";
const MAX_RECONNECT_ATTEMPTS = 2;
const RETRY_DELAY_MS = 450;

const BLUETOOTH_OFF_MESSAGE =
  "Bluetooth HP dalam keadaan mati. Nyalakan Bluetooth terlebih dahulu lalu coba lagi.";
const BLUETOOTH_UNSUPPORTED_MESSAGE =
  "Perangkat ini tidak mendukung koneksi Bluetooth.";

export interface ThermalPrinterDevice {
  device_name: string;
  inner_mac_address: string;
}

export interface PrinterConnectionCheckResult {
  connected: boolean;
  printer: ThermalPrinterDevice | null;
  message: string;
  checkedAt: string;
}

export interface ThermalPrinterState {
  devices: ThermalPrinterDevice[];
  connectedPrinter: ThermalPrinterDevice | null;
  savedPrinter: ThermalPrinterDevice | null;
  isScanning: boolean;
  isConnecting: boolean;
  connectingAddress: string | null;
  isPrinting: boolean;
  isCheckingConnection: boolean;
  lastCheckResult: PrinterConnectionCheckResult | null;
  errorMessage: string | null;
  permissionDeniedPermanently: boolean;
  isNativeSupported: boolean;
}

export interface PrinterOptions extends EscPosEncodeOptions {
  /** Dipertahankan untuk kompatibilitas opsi pemanggil */
  encoding?: string;
}

export interface PrintExecutionOptions {
  /** Override opsi ESC/POS saat mengirim struk (cut, beep, tailingLine) */
  printerOptions?: PrinterOptions;
  /** Jumlah percobaan sambung ulang otomatis jika koneksi putus (default: 2) */
  maxRetries?: number;
}

type Listener = () => void;

const isNativeBleAvailable = (): boolean =>
  Platform.OS !== "web" && Boolean(isThermalPrinterNativeAvailable);

/**
 * Shared singleton store agar status koneksi printer sinkron di seluruh halaman kasir
 * tanpa memerlukan Context Provider tambahan dan aman dari memory leak saat unmount.
 */
let storeState: ThermalPrinterState = {
  devices: [],
  connectedPrinter: null,
  savedPrinter: null,
  isScanning: false,
  isConnecting: false,
  connectingAddress: null,
  isPrinting: false,
  isCheckingConnection: false,
  lastCheckResult: null,
  errorMessage: null,
  permissionDeniedPermanently: false,
  isNativeSupported: isNativeBleAvailable(),
};

const listeners = new Set<Listener>();
let hasAttemptedInitialHydration = false;
let connectGeneration = 0;
let cancelGeneration = 0;
let activeConnectPromise: Promise<boolean> | null = null;
let activeConnectTargetMac: string | null = null;
let activeConnectSilent = true;
let activeConnectMaxRetries = 1;
let activeCheckPromise: Promise<PrinterConnectionCheckResult> | null = null;
let isPrintLocked = false;

function emitState(partial: Partial<ThermalPrinterState>): void {
  storeState = { ...storeState, ...partial };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Mengembalikan snapshot state thermal printer terbaru secara sinkron
 * (menghindari stale closure pada handler async UI setelah connect/print).
 */
export function getThermalPrinterState(): ThermalPrinterState {
  return storeState;
}

function getSnapshot(): ThermalPrinterState {
  return storeState;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatCheckTimestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function normalizeDevice(
  device: Partial<NativeBondedDevice>,
  fallbackName = "Printer Bluetooth",
): ThermalPrinterDevice {
  return {
    device_name: (device.device_name || fallbackName).trim() || fallbackName,
    inner_mac_address: (device.inner_mac_address || "").trim(),
  };
}

function sameMac(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function resolveConnectedDeviceByAddress(
  address: string,
  fallbackTarget?: ThermalPrinterDevice | null,
): ThermalPrinterDevice {
  const cleanAddress = address.trim();
  const candidates: (ThermalPrinterDevice | null | undefined)[] = [
    storeState.connectedPrinter,
    storeState.savedPrinter,
    fallbackTarget,
    ...storeState.devices,
  ];

  for (const candidate of candidates) {
    if (candidate && sameMac(candidate.inner_mac_address, cleanAddress)) {
      return {
        device_name: candidate.device_name || "Printer Bluetooth",
        inner_mac_address: cleanAddress,
      };
    }
  }

  return {
    device_name: "Printer Bluetooth",
    inner_mac_address: cleanAddress,
  };
}

/**
 * Menerjemahkan pesan error native Android/iOS ke pesan ramah kasir.
 */
function mapNativeErrorToFriendlyMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : String(error ?? "");
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code.toLowerCase()
      : "";
  const lower = `${code} ${raw}`.toLowerCase();

  if (
    lower.includes("err_bt_off") ||
    (lower.includes("bluetooth") &&
      (lower.includes("off") ||
        lower.includes("disabled") ||
        lower.includes("not enable") ||
        lower.includes("mati")))
  ) {
    return BLUETOOTH_OFF_MESSAGE;
  }

  if (
    lower.includes("err_bt_unsupported") ||
    lower.includes("not support") ||
    lower.includes("no bluetooth adapter")
  ) {
    return BLUETOOTH_UNSUPPORTED_MESSAGE;
  }

  if (
    lower.includes("err_bt_permission") ||
    lower.includes("permission") ||
    lower.includes("securityexception") ||
    lower.includes("denied")
  ) {
    return "Izin Bluetooth belum diberikan. Aktifkan izin Perangkat Sekitar di Pengaturan HP.";
  }

  if (
    lower.includes("err_bt_write") ||
    lower.includes("err_bt_not_connected") ||
    lower.includes("err_bt_connect") ||
    lower.includes("ioexception") ||
    lower.includes("connect") ||
    lower.includes("socket") ||
    lower.includes("timeout") ||
    lower.includes("unreachable") ||
    lower.includes("broken pipe")
  ) {
    return "Gagal menyambung atau mengirim data ke printer. Pastikan printer menyala, kertas terpasang, dan berada dekat HP.";
  }

  if (lower.includes("no device") || lower.includes("not found")) {
    return "Printer Bluetooth tidak ditemukan. Pastikan printer sudah di-pair di Pengaturan Bluetooth HP.";
  }

  return raw.trim() || "Terjadi kendala pada koneksi printer Bluetooth.";
}

/**
 * Memastikan perangkat mendukung Bluetooth dan adapter Bluetooth sedang aktif.
 */
async function checkBluetoothAdapterReady(): Promise<{
  ready: boolean;
  message?: string;
}> {
  try {
    const supported = await nativeIsBluetoothSupported();
    if (!supported) {
      return {
        ready: false,
        message: BLUETOOTH_UNSUPPORTED_MESSAGE,
      };
    }

    const enabled = await nativeIsBluetoothEnabled();
    if (!enabled) {
      return {
        ready: false,
        message: BLUETOOTH_OFF_MESSAGE,
      };
    }

    return { ready: true };
  } catch (err) {
    return {
      ready: false,
      message: mapNativeErrorToFriendlyMessage(err),
    };
  }
}

/**
 * Daftar izin runtime Android sesuai API level:
 * - Android 12+ (API 31+): BLUETOOTH_SCAN, BLUETOOTH_CONNECT
 * - Android <= 11: ACCESS_FINE_LOCATION
 */
function getRequiredAndroidPermissions(): Permission[] {
  if (Platform.OS !== "android") return [];

  const apiLevel = Number(Platform.Version);
  if (apiLevel >= 31) {
    return [
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    ];
  }

  return [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
}

async function checkBluetoothPermissionsSilently(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  const required = getRequiredAndroidPermissions();
  const checks = await Promise.all(
    required.map((perm) => PermissionsAndroid.check(perm)),
  );
  return checks.every(Boolean);
}

async function requestBluetoothPermissions(): Promise<{
  granted: boolean;
  neverAskAgain: boolean;
  message?: string;
}> {
  if (Platform.OS !== "android") {
    return { granted: true, neverAskAgain: false };
  }

  const required = getRequiredAndroidPermissions();
  const alreadyGranted = await checkBluetoothPermissionsSilently();
  if (alreadyGranted) {
    return { granted: true, neverAskAgain: false };
  }

  const results = await PermissionsAndroid.requestMultiple(required);
  const statuses = required.map((perm) => results[perm]);

  const allGranted = statuses.every(
    (status) => status === PermissionsAndroid.RESULTS.GRANTED,
  );
  if (allGranted) {
    return { granted: true, neverAskAgain: false };
  }

  const neverAskAgain = statuses.some(
    (status) => status === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN,
  );

  return {
    granted: false,
    neverAskAgain,
    message: neverAskAgain
      ? "Izin Bluetooth diblokir permanen. Buka Pengaturan Aplikasi lalu aktifkan izin Perangkat Sekitar."
      : "Izin Bluetooth diperlukan agar aplikasi bisa memindai dan menghubungkan printer thermal.",
  };
}

async function readSavedPrinterFromStorage(): Promise<ThermalPrinterDevice | null> {
  try {
    const raw = await AsyncStorage.getItem(LAST_PRINTER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ThermalPrinterDevice>;
    if (
      typeof parsed?.inner_mac_address === "string" &&
      parsed.inner_mac_address.trim().length > 0
    ) {
      return {
        inner_mac_address: parsed.inner_mac_address.trim(),
        device_name:
          typeof parsed.device_name === "string" && parsed.device_name.trim()
            ? parsed.device_name.trim()
            : "Printer Tersimpan",
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function persistLastPrinter(
  printer: ThermalPrinterDevice | null,
): Promise<void> {
  try {
    if (!printer) {
      await AsyncStorage.removeItem(LAST_PRINTER_STORAGE_KEY);
      return;
    }
    await AsyncStorage.setItem(
      LAST_PRINTER_STORAGE_KEY,
      JSON.stringify(printer),
    );
  } catch {
    // Jangan gagalkan alur cetak jika AsyncStorage gagal menulis
  }
}

/**
 * Mencoba koneksi Bluetooth dengan retry otomatis (default 2x) untuk menangani
 * printer yang baru bangun dari sleep mode atau socket RFCOMM terputus.
 */
async function connectWithRetryInternal(
  printer: ThermalPrinterDevice,
  maxRetries = MAX_RECONNECT_ATTEMPTS,
  silent = false,
): Promise<boolean> {
  if (!isNativeBleAvailable()) {
    if (!silent) {
      emitState({
        errorMessage:
          "Modul printer Bluetooth tidak tersedia di Expo Go/Web. Gunakan Development Build atau APK Android.",
      });
    }
    return false;
  }

  const targetMac = printer.inner_mac_address.trim();
  const requestedAttempts = Math.max(1, maxRetries);

  // Jika koneksi ke MAC yang sama sedang berlangsung, gabungkan (coalesce)
  // sambil meng-upgrade opsi silent/maxRetries agar panggilan eksplisit tidak teredam.
  if (activeConnectPromise && sameMac(activeConnectTargetMac, targetMac)) {
    if (!silent) {
      activeConnectSilent = false;
      emitState({ errorMessage: null });
    }
    if (requestedAttempts > activeConnectMaxRetries) {
      activeConnectMaxRetries = requestedAttempts;
    }
    return activeConnectPromise;
  }

  // Jika sedang menyambung ke MAC berbeda, batalkan generasi sebelumnya secara bersih
  const previousPromise = activeConnectPromise;
  const myGeneration = ++connectGeneration;
  activeConnectTargetMac = targetMac;
  activeConnectSilent = silent;
  activeConnectMaxRetries = requestedAttempts;

  const abortPreviousPromise = previousPromise
    ? nativeDisconnectPrinter().catch(() => undefined)
    : null;

  const run = async (): Promise<boolean> => {
    if (previousPromise) {
      await Promise.all([
        abortPreviousPromise,
        previousPromise.catch(() => false),
      ]);
      if (myGeneration !== connectGeneration) {
        return false;
      }
    }

    const adapterStatus = await checkBluetoothAdapterReady();
    if (myGeneration !== connectGeneration) {
      return false;
    }
    if (!adapterStatus.ready) {
      emitState({
        connectedPrinter: null,
        isConnecting: false,
        connectingAddress: null,
        errorMessage: activeConnectSilent
          ? storeState.errorMessage
          : adapterStatus.message || BLUETOOTH_OFF_MESSAGE,
      });
      return false;
    }

    emitState({
      isConnecting: true,
      connectingAddress: targetMac,
      ...(activeConnectSilent ? {} : { errorMessage: null }),
    });

    let lastError: unknown = null;

    for (let attempt = 1; attempt <= activeConnectMaxRetries; attempt++) {
      if (myGeneration !== connectGeneration) {
        return false;
      }

      try {
        const connectedNative = await nativeConnectPrinter(targetMac);

        if (myGeneration !== connectGeneration) {
          await nativeDisconnectPrinter().catch(() => undefined);
          return false;
        }

        const normalized: ThermalPrinterDevice = normalizeDevice(
          {
            device_name: connectedNative?.device_name || printer.device_name,
            inner_mac_address:
              connectedNative?.inner_mac_address || targetMac,
          },
          printer.device_name || "Printer Bluetooth",
        );

        await persistLastPrinter(normalized);

        if (myGeneration !== connectGeneration) {
          if (!storeState.savedPrinter) {
            await persistLastPrinter(null);
          }
          await nativeDisconnectPrinter().catch(() => undefined);
          return false;
        }

        emitState({
          connectedPrinter: normalized,
          savedPrinter: normalized,
          isConnecting: false,
          connectingAddress: null,
          errorMessage: null,
          permissionDeniedPermanently: false,
        });
        return true;
      } catch (err) {
        lastError = err;

        if (myGeneration !== connectGeneration) {
          return false;
        }

        // Jangan retry percuma jika Bluetooth ternyata dimatikan
        const btStillOn = await nativeIsBluetoothEnabled().catch(() => false);
        if (myGeneration !== connectGeneration) {
          return false;
        }
        if (!btStillOn) {
          lastError = new Error(BLUETOOTH_OFF_MESSAGE);
          break;
        }

        try {
          await nativeDisconnectPrinter();
        } catch {
          // Abaikan error saat reset socket sebelum retry berikutnya
        }

        if (myGeneration !== connectGeneration) {
          return false;
        }

        if (attempt < activeConnectMaxRetries) {
          await sleep(RETRY_DELAY_MS * attempt);
          if (myGeneration !== connectGeneration) {
            return false;
          }
        }
      }
    }

    if (myGeneration !== connectGeneration) {
      return false;
    }

    emitState({
      connectedPrinter: null,
      isConnecting: false,
      connectingAddress: null,
      errorMessage: activeConnectSilent
        ? storeState.errorMessage
        : mapNativeErrorToFriendlyMessage(lastError),
    });
    return false;
  };

  let currentPromise: Promise<boolean>;
  currentPromise = run().finally(() => {
    if (activeConnectPromise === currentPromise) {
      activeConnectPromise = null;
      activeConnectTargetMac = null;
    }
  });

  activeConnectPromise = currentPromise;
  return currentPromise;
}

async function hydrateAndAutoReconnectOnce(): Promise<void> {
  if (hasAttemptedInitialHydration) return;
  hasAttemptedInitialHydration = true;

  const startGeneration = connectGeneration;
  const saved = await readSavedPrinterFromStorage();
  if (!saved || startGeneration !== connectGeneration) return;

  emitState({ savedPrinter: saved });

  if (!isNativeBleAvailable()) return;

  // Jangan memunculkan dialog izin mendadak saat app baru dibuka;
  // auto-reconnect di latar belakang hanya jalan jika izin sudah diberikan sebelumnya.
  const hasPerms = await checkBluetoothPermissionsSilently();
  if (!hasPerms || startGeneration !== connectGeneration) return;

  const btEnabled = await nativeIsBluetoothEnabled().catch(() => false);
  if (!btEnabled || startGeneration !== connectGeneration) return;

  try {
    const alreadyConnected = await nativeIsPrinterConnected();
    if (startGeneration !== connectGeneration) return;
    if (alreadyConnected) {
      const addr = await nativeGetConnectedPrinterAddress();
      if (startGeneration !== connectGeneration) return;
      if (addr) {
        emitState({
          connectedPrinter: resolveConnectedDeviceByAddress(addr, saved),
        });
        return;
      }
    }
  } catch {
    // Lanjutkan ke percobaan reconnect normal
  }

  if (startGeneration !== connectGeneration || !storeState.savedPrinter) {
    return;
  }

  await connectWithRetryInternal(saved, 1, true);
}

/**
 * Custom hook modular untuk mengelola Bluetooth thermal printer 58mm
 * (izin Android 12+, persistensi AsyncStorage, auto-reconnect, retry, dan cetak struk).
 */
export function useThermalPrinter(options?: { autoReconnectOnMount?: boolean }) {
  const autoReconnectOnMount = options?.autoReconnectOnMount ?? true;
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    if (autoReconnectOnMount) {
      void hydrateAndAutoReconnectOnce();
    }
    return () => {
      isMountedRef.current = false;
    };
  }, [autoReconnectOnMount]);

  const clearError = useCallback(() => {
    emitState({ errorMessage: null });
  }, []);

  /**
   * Meminta izin Bluetooth (Android 12+) lalu memindai daftar perangkat ter-pair.
   */
  const scanPrinters = useCallback(async (): Promise<ThermalPrinterDevice[]> => {
    if (!isNativeBleAvailable()) {
      emitState({
        errorMessage:
          "Fitur scan Bluetooth membutuhkan Development Build / APK Android (tidak berjalan di Expo Go atau Web).",
      });
      return [];
    }

    const perm = await requestBluetoothPermissions();
    if (!perm.granted) {
      emitState({
        errorMessage: perm.message || "Izin Bluetooth ditolak.",
        permissionDeniedPermanently: perm.neverAskAgain,
      });
      return [];
    }

    const adapterStatus = await checkBluetoothAdapterReady();
    if (!adapterStatus.ready) {
      emitState({
        connectedPrinter: null,
        isScanning: false,
        errorMessage: adapterStatus.message || BLUETOOTH_OFF_MESSAGE,
        permissionDeniedPermanently: false,
      });
      return [];
    }

    emitState({
      isScanning: true,
      errorMessage: null,
      permissionDeniedPermanently: false,
    });

    try {
      const rawList = await nativeGetBondedDevices();
      const uniqueMap = new Map<string, ThermalPrinterDevice>();

      for (const item of rawList ?? []) {
        const normalized = normalizeDevice(item);
        if (normalized.inner_mac_address) {
          uniqueMap.set(normalized.inner_mac_address, normalized);
        }
      }

      const list = Array.from(uniqueMap.values());
      emitState({
        devices: list,
        isScanning: false,
        errorMessage:
          list.length === 0
            ? "Tidak ada printer terdeteksi. Pair printer terlebih dahulu di Pengaturan Bluetooth HP."
            : null,
      });
      return list;
    } catch (err) {
      emitState({
        isScanning: false,
        errorMessage: mapNativeErrorToFriendlyMessage(err),
      });
      return [];
    }
  }, []);

  /**
   * Menghubungkan ke printer tertentu dan menyimpannya sebagai printer terakhir di AsyncStorage.
   */
  const connectPrinter = useCallback(
    async (printer: ThermalPrinterDevice): Promise<boolean> => {
      const perm = await requestBluetoothPermissions();
      if (!perm.granted) {
        emitState({
          errorMessage: perm.message || "Izin Bluetooth ditolak.",
          permissionDeniedPermanently: perm.neverAskAgain,
        });
        return false;
      }

      return connectWithRetryInternal(printer, MAX_RECONNECT_ATTEMPTS, false);
    },
    [],
  );

  /**
   * Memutuskan koneksi Bluetooth aktif saat ini (tetap menyimpan printer terakhir untuk reconnect nanti).
   */
  const disconnectPrinter = useCallback(async (): Promise<void> => {
    connectGeneration++;
    cancelGeneration++;
    activeConnectTargetMac = null;
    emitState({
      connectedPrinter: null,
      isConnecting: false,
      connectingAddress: null,
      lastCheckResult: null,
      errorMessage: null,
    });
    if (isNativeBleAvailable()) {
      try {
        await nativeDisconnectPrinter();
      } catch {
        // Abaikan bila socket memang sudah tertutup
      }
    }
  }, []);

  /**
   * Memutuskan koneksi dan menghapus printer tersimpan dari AsyncStorage.
   */
  const forgetSavedPrinter = useCallback(async (): Promise<void> => {
    const myGen = ++connectGeneration;
    cancelGeneration++;
    activeConnectTargetMac = null;
    emitState({
      connectedPrinter: null,
      savedPrinter: null,
      isConnecting: false,
      connectingAddress: null,
      lastCheckResult: null,
      errorMessage: null,
    });
    if (isNativeBleAvailable()) {
      try {
        await nativeDisconnectPrinter();
      } catch {
        // Abaikan bila socket memang sudah tertutup
      }
    }
    await persistLastPrinter(null);
    if (myGen === connectGeneration) {
      emitState({
        connectedPrinter: null,
        savedPrinter: null,
        lastCheckResult: null,
      });
    }
  }, []);

  /**
   * Memverifikasi status koneksi Bluetooth & kesiapan printer thermal secara langsung
   * melalui adapter & socket RFCOMM native (plus 1x reconnect jika ada printer tersimpan).
   */
  const checkConnectionStatus = useCallback(
    async (): Promise<PrinterConnectionCheckResult> => {
      if (activeCheckPromise) {
        return activeCheckPromise;
      }

      const run = async (): Promise<PrinterConnectionCheckResult> => {
        const startGeneration = connectGeneration;
        const startCancelGeneration = cancelGeneration;
        emitState({
          isCheckingConnection: true,
          errorMessage: null,
        });

        const buildCancelledResult = (): PrinterConnectionCheckResult => {
          const result: PrinterConnectionCheckResult = {
            connected: false,
            printer: null,
            message: "Pemeriksaan koneksi dibatalkan.",
            checkedAt: formatCheckTimestamp(),
          };
          emitState({
            isCheckingConnection: false,
          });
          return result;
        };

        try {
          if (!isNativeBleAvailable()) {
            const message =
              "Modul printer Bluetooth tidak tersedia di Expo Go/Web. Gunakan Development Build atau APK Android.";
            const result: PrinterConnectionCheckResult = {
              connected: false,
              printer: null,
              message,
              checkedAt: formatCheckTimestamp(),
            };
            emitState({
              connectedPrinter: null,
              isCheckingConnection: false,
              lastCheckResult: result,
              errorMessage: message,
            });
            return result;
          }

          const perm = await requestBluetoothPermissions();
          if (startGeneration !== connectGeneration) {
            return buildCancelledResult();
          }
          if (!perm.granted) {
            const message = perm.message || "Izin Bluetooth belum diberikan.";
            const result: PrinterConnectionCheckResult = {
              connected: false,
              printer: null,
              message,
              checkedAt: formatCheckTimestamp(),
            };
            emitState({
              connectedPrinter: null,
              isCheckingConnection: false,
              lastCheckResult: result,
              errorMessage: message,
              permissionDeniedPermanently: perm.neverAskAgain,
            });
            return result;
          }

          const adapterStatus = await checkBluetoothAdapterReady();
          if (startGeneration !== connectGeneration) {
            return buildCancelledResult();
          }
          if (!adapterStatus.ready) {
            const message = adapterStatus.message || BLUETOOTH_OFF_MESSAGE;
            const result: PrinterConnectionCheckResult = {
              connected: false,
              printer: null,
              message,
              checkedAt: formatCheckTimestamp(),
            };
            emitState({
              connectedPrinter: null,
              isCheckingConnection: false,
              lastCheckResult: result,
              errorMessage: message,
              permissionDeniedPermanently: false,
            });
            return result;
          }

          let target = storeState.connectedPrinter ?? storeState.savedPrinter;
          if (!target) {
            target = await readSavedPrinterFromStorage();
            if (startGeneration !== connectGeneration) {
              return buildCancelledResult();
            }
            if (target) {
              emitState({ savedPrinter: target });
            }
          }

          // Cek status socket RFCOMM native yang sebenarnya (bukan state JS semata)
          const isNativeSocketConnected = await nativeIsPrinterConnected();
          if (startGeneration !== connectGeneration) {
            return buildCancelledResult();
          }
          if (isNativeSocketConnected) {
            const connectedAddress = await nativeGetConnectedPrinterAddress();
            if (startGeneration !== connectGeneration) {
              return buildCancelledResult();
            }
            const activePrinter = connectedAddress
              ? resolveConnectedDeviceByAddress(connectedAddress, target)
              : target;

            if (activePrinter) {
              const result: PrinterConnectionCheckResult = {
                connected: true,
                printer: activePrinter,
                message: `Printer ${activePrinter.device_name} terhubung dan siap cetak.`,
                checkedAt: formatCheckTimestamp(),
              };
              emitState({
                connectedPrinter: activePrinter,
                savedPrinter: storeState.savedPrinter ?? activePrinter,
                isCheckingConnection: false,
                lastCheckResult: result,
                errorMessage: null,
                permissionDeniedPermanently: false,
              });
              return result;
            }
          }

          // Socket native tidak aktif -> bersihkan state lama bila sebelumnya dianggap terhubung
          if (storeState.connectedPrinter) {
            emitState({ connectedPrinter: null });
          }

          // Verifikasi ulang savedPrinter & generation tepat sebelum mencoba reconnect
          const currentTarget =
            storeState.connectedPrinter ?? storeState.savedPrinter;
          if (startGeneration !== connectGeneration) {
            return buildCancelledResult();
          }

          if (!currentTarget) {
            const result: PrinterConnectionCheckResult = {
              connected: false,
              printer: null,
              message:
                "Bluetooth aktif, tetapi belum ada printer yang terhubung atau tersimpan. Pilih printer dari daftar perangkat.",
              checkedAt: formatCheckTimestamp(),
            };
            emitState({
              connectedPrinter: null,
              isCheckingConnection: false,
              lastCheckResult: result,
              errorMessage: null,
              permissionDeniedPermanently: false,
            });
            return result;
          }

          // Coba 1x reconnect ke printer tersimpan saat socket sedang terputus
          const reconnected = await connectWithRetryInternal(
            currentTarget,
            1,
            false,
          );
          if (
            startCancelGeneration !== cancelGeneration ||
            (!storeState.savedPrinter && !storeState.connectedPrinter) ||
            (!reconnected &&
              (storeState.isConnecting || storeState.connectedPrinter !== null))
          ) {
            return buildCancelledResult();
          }
          if (reconnected) {
            const activePrinter = storeState.connectedPrinter ?? currentTarget;
            const result: PrinterConnectionCheckResult = {
              connected: true,
              printer: activePrinter,
              message: `Berhasil terhubung ke ${activePrinter.device_name}. Siap cetak struk.`,
              checkedAt: formatCheckTimestamp(),
            };
            emitState({
              connectedPrinter: activePrinter,
              isCheckingConnection: false,
              lastCheckResult: result,
              errorMessage: null,
              permissionDeniedPermanently: false,
            });
            return result;
          }

          const failMessage =
            storeState.errorMessage ||
            `Printer ${currentTarget.device_name} tidak merespons. Pastikan printer menyala dan berada dekat HP.`;
          const result: PrinterConnectionCheckResult = {
            connected: false,
            printer: null,
            message: failMessage,
            checkedAt: formatCheckTimestamp(),
          };
          emitState({
            connectedPrinter: null,
            isCheckingConnection: false,
            lastCheckResult: result,
            errorMessage: failMessage,
          });
          return result;
        } catch (err) {
          const message = mapNativeErrorToFriendlyMessage(err);
          const result: PrinterConnectionCheckResult = {
            connected: false,
            printer: null,
            message,
            checkedAt: formatCheckTimestamp(),
          };
          emitState({
            connectedPrinter: null,
            isCheckingConnection: false,
            lastCheckResult: result,
            errorMessage: message,
          });
          return result;
        }
      };

      activeCheckPromise = run().finally(() => {
        activeCheckPromise = null;
      });

      return activeCheckPromise;
    },
    [],
  );

  /**
   * Connection Guard: memastikan adapter Bluetooth aktif & socket RFCOMM native benar-benar terhubung
   * sebelum mengirim data cetak. Jika terputus padahal ada printer tersimpan, lakukan auto-reconnect.
   */
  const ensureConnected = useCallback(
    async (maxRetries = MAX_RECONNECT_ATTEMPTS): Promise<boolean> => {
      const startCancelGeneration = cancelGeneration;
      if (!isNativeBleAvailable()) {
        emitState({
          errorMessage:
            "Modul printer Bluetooth hanya tersedia di Development Build / APK Android.",
        });
        return false;
      }

      const perm = await requestBluetoothPermissions();
      if (startCancelGeneration !== cancelGeneration) {
        return false;
      }
      if (!perm.granted) {
        emitState({
          errorMessage: perm.message || "Izin Bluetooth ditolak.",
          permissionDeniedPermanently: perm.neverAskAgain,
        });
        return false;
      }

      const adapterStatus = await checkBluetoothAdapterReady();
      if (startCancelGeneration !== cancelGeneration) {
        return false;
      }
      if (!adapterStatus.ready) {
        emitState({
          connectedPrinter: null,
          errorMessage: adapterStatus.message || BLUETOOTH_OFF_MESSAGE,
          permissionDeniedPermanently: false,
        });
        return false;
      }

      let target = storeState.connectedPrinter ?? storeState.savedPrinter;
      if (!target) {
        target = await readSavedPrinterFromStorage();
        if (startCancelGeneration !== cancelGeneration) {
          return false;
        }
        if (target) {
          emitState({ savedPrinter: target });
        }
      }

      // Cek kondisi socket native yang sesungguhnya
      try {
        const nativeConnected = await nativeIsPrinterConnected();
        if (startCancelGeneration !== cancelGeneration) {
          return false;
        }
        if (nativeConnected) {
          const nativeAddress = await nativeGetConnectedPrinterAddress();
          if (startCancelGeneration !== cancelGeneration) {
            return false;
          }
          if (
            nativeAddress &&
            (!target || sameMac(nativeAddress, target.inner_mac_address))
          ) {
            const resolved = resolveConnectedDeviceByAddress(
              nativeAddress,
              target,
            );
            if (
              !storeState.connectedPrinter ||
              !sameMac(
                storeState.connectedPrinter.inner_mac_address,
                resolved.inner_mac_address,
              )
            ) {
              emitState({ connectedPrinter: resolved });
            }
            return true;
          }
        }
      } catch {
        // Lanjutkan ke alur reconnect di bawah
      }

      if (startCancelGeneration !== cancelGeneration) {
        return false;
      }

      if (storeState.connectedPrinter) {
        emitState({ connectedPrinter: null });
      }

      const currentTarget = storeState.savedPrinter ?? target;
      if (!currentTarget || startCancelGeneration !== cancelGeneration) {
        return false;
      }

      return connectWithRetryInternal(currentTarget, maxRetries, false);
    },
    [],
  );

  /**
   * Mencetak struk (menerima ReceiptPayload, FormattedReceipt, atau string ESC/POS bertag)
   * dengan connection guard, pure-TS ESC/POS encoder (QR sebelum paperFeed & cut),
   * dan 1x silent reconnect + re-write otomatis jika socket putus saat menulis.
   */
  const printReceipt = useCallback(
    async (
      input: ReceiptPayload | FormattedReceipt | string,
      execOptions?: PrintExecutionOptions,
    ): Promise<boolean> => {
      // Kunci sinkron sebelum await apa pun agar double-tap tidak memicu cetak ganda (TOCTOU)
      if (isPrintLocked || storeState.isPrinting) return false;
      isPrintLocked = true;
      emitState({ isPrinting: true, errorMessage: null });

      try {
        const maxRetries = execOptions?.maxRetries ?? MAX_RECONNECT_ATTEMPTS;
        const ready = await ensureConnected(maxRetries);
        if (!ready) {
          return false;
        }

        const retryTarget = storeState.connectedPrinter ?? storeState.savedPrinter;

        const logoBase64 =
          typeof input !== "string" &&
          typeof input.logoBase64 === "string" &&
          input.logoBase64.trim().length > 0
            ? input.logoBase64.trim()
            : undefined;

        const escPosBase64 = encodeEscPosReceiptBase64(input, {
          cut: execOptions?.printerOptions?.cut ?? true,
          beep: execOptions?.printerOptions?.beep ?? false,
          tailingLine: execOptions?.printerOptions?.tailingLine,
        });

        const sendToPrinter = async (): Promise<void> => {
          if (logoBase64) {
            const logoWritten = await nativeWriteImageBase64(logoBase64, 240);
            if (!logoWritten) {
              throw new Error(
                "ERR_BT_WRITE: Printer tidak mengonfirmasi penerimaan data logo.",
              );
            }
          }

          const written = await nativeWriteBase64(escPosBase64);
          if (!written) {
            throw new Error(
              "ERR_BT_WRITE: Printer tidak mengonfirmasi penerimaan data cetak.",
            );
          }
        };

        try {
          await sendToPrinter();
        } catch (firstWriteErr) {
          // Cek apakah Bluetooth dimatikan sebelum mencoba silent reconnect
          const btEnabled = await nativeIsBluetoothEnabled().catch(() => false);
          if (!btEnabled) {
            throw new Error(BLUETOOTH_OFF_MESSAGE);
          }

          if (!retryTarget) {
            throw firstWriteErr;
          }

          // Tutup socket yang rusak lalu lakukan 1x silent reconnect + re-write
          await nativeDisconnectPrinter().catch(() => undefined);
          await sleep(300);

          const reconnected = await connectWithRetryInternal(
            retryTarget,
            1,
            true,
          );
          if (!reconnected) {
            throw firstWriteErr;
          }

          await sendToPrinter();
        }

        if (isMountedRef.current) {
          emitState({ isPrinting: false, errorMessage: null });
        } else {
          emitState({ isPrinting: false });
        }
        return true;
      } catch (err) {
        emitState({
          isPrinting: false,
          connectedPrinter: null,
          errorMessage: mapNativeErrorToFriendlyMessage(err),
        });
        return false;
      } finally {
        isPrintLocked = false;
        if (storeState.isPrinting) {
          emitState({ isPrinting: false });
        }
      }
    },
    [ensureConnected],
  );

  /**
   * Mencetak struk uji coba 58mm untuk verifikasi kertas & koneksi.
   */
  const printTestPage = useCallback(
    async (storeName?: string): Promise<boolean> => {
      const printerName =
        storeState.connectedPrinter?.device_name ||
        storeState.savedPrinter?.device_name ||
        "Thermal 58mm";
      const testText = formatTestReceipt(printerName, storeName);
      return printReceipt(testText);
    },
    [printReceipt],
  );

  return {
    ...state,
    scanPrinters,
    connectPrinter,
    disconnectPrinter,
    forgetSavedPrinter,
    checkConnectionStatus,
    ensureConnected,
    printReceipt,
    printTestPage,
    clearError,
  };
}
