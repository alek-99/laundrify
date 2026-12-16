const { withAndroidManifest } = require("expo/config-plugins");

const BLUETOOTH_PERMISSIONS = [
  {
    "android:name": "android.permission.BLUETOOTH",
    "android:maxSdkVersion": "30",
  },
  {
    "android:name": "android.permission.BLUETOOTH_ADMIN",
    "android:maxSdkVersion": "30",
  },
  {
    "android:name": "android.permission.BLUETOOTH_SCAN",
    "android:usesPermissionFlags": "neverForLocation",
    "tools:targetApi": "s",
  },
  {
    "android:name": "android.permission.BLUETOOTH_CONNECT",
  },
  {
    "android:name": "android.permission.ACCESS_FINE_LOCATION",
    "android:maxSdkVersion": "30",
  },
];

function upsertPermission(permissions, attrs) {
  const name = attrs["android:name"];
  const existingIndex = permissions.findIndex(
    (entry) => entry && entry.$ && entry.$["android:name"] === name
  );

  if (existingIndex >= 0) {
    permissions[existingIndex] = {
      ...permissions[existingIndex],
      $: { ...permissions[existingIndex].$, ...attrs },
    };
  } else {
    permissions.push({ $: { ...attrs } });
  }
}

function withBluetoothThermalPrinter(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    if (!manifest.$) {
      manifest.$ = {};
    }
    if (!manifest.$["xmlns:tools"]) {
      manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
    }

    if (!Array.isArray(manifest["uses-permission"])) {
      manifest["uses-permission"] = [];
    }

    for (const permissionAttrs of BLUETOOTH_PERMISSIONS) {
      upsertPermission(manifest["uses-permission"], permissionAttrs);
    }

    return modConfig;
  });
}

module.exports = withBluetoothThermalPrinter;
