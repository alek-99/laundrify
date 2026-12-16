import { requireOptionalNativeModule } from "expo-modules-core";

export interface NativeBondedDevice {
  device_name: string;
  inner_mac_address: string;
}

interface ThermalPrinterNativeModule {
  isBluetoothSupported(): Promise<boolean>;
  isBluetoothEnabled(): Promise<boolean>;
  getBondedDevices(): Promise<NativeBondedDevice[]>;
  connectPrinter(macAddress: string): Promise<NativeBondedDevice>;
  isPrinterConnected(): Promise<boolean>;
  getConnectedPrinterAddress(): Promise<string | null>;
  disconnectPrinter(): Promise<void>;
  writeBase64(base64Data: string): Promise<boolean>;
  writeImageBase64(base64Data: string, maxWidth: number): Promise<boolean>;
}

function loadNativeModule(): ThermalPrinterNativeModule | null {
  try {
    return requireOptionalNativeModule<ThermalPrinterNativeModule>(
      "ThermalPrinter"
    );
  } catch {
    return null;
  }
}

const ThermalPrinterNative = loadNativeModule();

export const isThermalPrinterNativeAvailable: boolean =
  ThermalPrinterNative !== null;

function requireModule(): ThermalPrinterNativeModule {
  if (!ThermalPrinterNative) {
    const error = new Error(
      "Modul native Bluetooth thermal printer tidak tersedia di platform ini."
    ) as Error & { code?: string };
    error.code = "ERR_NATIVE_UNAVAILABLE";
    throw error;
  }
  return ThermalPrinterNative;
}

export async function isBluetoothSupported(): Promise<boolean> {
  if (!ThermalPrinterNative) {
    return false;
  }
  return ThermalPrinterNative.isBluetoothSupported();
}

export async function isBluetoothEnabled(): Promise<boolean> {
  if (!ThermalPrinterNative) {
    return false;
  }
  return ThermalPrinterNative.isBluetoothEnabled();
}

export async function getBondedDevices(): Promise<NativeBondedDevice[]> {
  return requireModule().getBondedDevices();
}

export async function connectPrinter(
  macAddress: string
): Promise<NativeBondedDevice> {
  return requireModule().connectPrinter(macAddress);
}

export async function isPrinterConnected(): Promise<boolean> {
  if (!ThermalPrinterNative) {
    return false;
  }
  return ThermalPrinterNative.isPrinterConnected();
}

export async function getConnectedPrinterAddress(): Promise<string | null> {
  if (!ThermalPrinterNative) {
    return null;
  }
  return ThermalPrinterNative.getConnectedPrinterAddress();
}

export async function disconnectPrinter(): Promise<void> {
  if (!ThermalPrinterNative) {
    return;
  }
  await ThermalPrinterNative.disconnectPrinter();
}

export async function writeBase64(base64Data: string): Promise<boolean> {
  return requireModule().writeBase64(base64Data);
}

export async function writeImageBase64(
  base64Data: string,
  maxWidth = 240,
): Promise<boolean> {
  return requireModule().writeImageBase64(base64Data, maxWidth);
}
