package expo.modules.thermalprinter

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.util.Locale
import java.util.UUID

class ThermalPrinterModule : Module() {
  private val ioLock = Any()

  @Volatile
  private var bluetoothSocket: BluetoothSocket? = null

  @Volatile
  private var connectedAddress: String? = null

  @Volatile
  private var connectedName: String? = null

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("ThermalPrinter")

    AsyncFunction<Boolean>("isBluetoothSupported") {
      getBluetoothAdapter() != null
    }

    AsyncFunction<Boolean>("isBluetoothEnabled") {
      getBluetoothAdapter()?.isEnabled == true
    }

    AsyncFunction<List<Map<String, String>>>("getBondedDevices") {
      fetchBondedDevices()
    }

    AsyncFunction("connectPrinter") { macAddress: String ->
      connectToDevice(macAddress)
    }

    AsyncFunction<Boolean>("isPrinterConnected") {
      synchronized(ioLock) {
        isSocketConnectedLocked()
      }
    }

    AsyncFunction<String?>("getConnectedPrinterAddress") {
      synchronized(ioLock) {
        if (isSocketConnectedLocked()) connectedAddress else null
      }
    }

    AsyncFunction("disconnectPrinter") {
      synchronized(ioLock) {
        closeSocketLocked()
      }
    }

    AsyncFunction("writeBase64") { base64Data: String ->
      writeBase64Data(base64Data)
    }

    OnDestroy {
      synchronized(ioLock) {
        closeSocketLocked()
      }
    }
  }

  private fun getBluetoothAdapter(): BluetoothAdapter? {
    val bluetoothManager = context.getSystemService(BluetoothManager::class.java)
    return bluetoothManager?.adapter
  }

  private fun hasBluetoothConnectPermission(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      return true
    }
    return context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) ==
      PackageManager.PERMISSION_GRANTED
  }

  private fun hasBluetoothScanPermission(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      return true
    }
    return context.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) ==
      PackageManager.PERMISSION_GRANTED
  }

  private fun requireBluetoothConnectPermission() {
    if (!hasBluetoothConnectPermission()) {
      throw CodedException(
        "ERR_BT_PERMISSION",
        "Izin Bluetooth (BLUETOOTH_CONNECT) belum diberikan.",
        null
      )
    }
  }

  private fun requireEnabledAdapter(): BluetoothAdapter {
    val adapter = getBluetoothAdapter()
      ?: throw CodedException(
        "ERR_BT_UNSUPPORTED",
        "Perangkat tidak mendukung Bluetooth.",
        null
      )

    if (!adapter.isEnabled) {
      throw CodedException(
        "ERR_BT_OFF",
        "Bluetooth HP dalam keadaan mati. Nyalakan Bluetooth terlebih dahulu.",
        null
      )
    }

    return adapter
  }

  @SuppressLint("MissingPermission")
  private fun fetchBondedDevices(): List<Map<String, String>> {
    requireBluetoothConnectPermission()
    val adapter = requireEnabledAdapter()

    val bondedDevices = try {
      adapter.bondedDevices.orEmpty()
    } catch (e: SecurityException) {
      throw CodedException(
        "ERR_BT_PERMISSION",
        "Izin Bluetooth ditolak saat membaca daftar perangkat terpasang.",
        e
      )
    }

    return bondedDevices
      .map { device ->
        val safeName = try {
          device.name?.takeIf { it.isNotBlank() } ?: DEFAULT_DEVICE_NAME
        } catch (_: SecurityException) {
          DEFAULT_DEVICE_NAME
        }
        mapOf(
          "device_name" to safeName,
          "inner_mac_address" to device.address
        )
      }
      .sortedBy { it["device_name"]?.lowercase(Locale.ROOT) ?: "" }
  }

  @SuppressLint("MissingPermission")
  private fun connectToDevice(macAddress: String): Map<String, String> {
    requireBluetoothConnectPermission()
    val adapter = requireEnabledAdapter()

    val normalizedMac = macAddress.trim().uppercase(Locale.ROOT)
    if (normalizedMac.isEmpty() || !BluetoothAdapter.checkBluetoothAddress(normalizedMac)) {
      throw CodedException(
        "ERR_BT_INVALID_ADDRESS",
        "Alamat MAC printer tidak valid: $macAddress",
        null
      )
    }

    return synchronized(ioLock) {
      if (isSocketConnectedLocked() && connectedAddress.equals(normalizedMac, ignoreCase = true)) {
        return@synchronized mapOf(
          "device_name" to (connectedName ?: DEFAULT_DEVICE_NAME),
          "inner_mac_address" to normalizedMac
        )
      }

      closeSocketLocked()

      if (hasBluetoothScanPermission()) {
        try {
          if (adapter.isDiscovering) {
            adapter.cancelDiscovery()
          }
        } catch (_: SecurityException) {
          // Ignore discovery cancellation failure if scan permission was revoked mid-call.
        }
      }

      val device: BluetoothDevice = try {
        adapter.getRemoteDevice(normalizedMac)
      } catch (e: IllegalArgumentException) {
        throw CodedException(
          "ERR_BT_INVALID_ADDRESS",
          "Alamat MAC printer tidak valid: $normalizedMac",
          e
        )
      }

      var socket: BluetoothSocket? = null
      var lastError: Throwable? = null

      try {
        val primarySocket = device.createRfcommSocketToServiceRecord(SPP_UUID)
        socket = primarySocket
        primarySocket.connect()
      } catch (primaryErr: SecurityException) {
        closeQuietly(socket)
        throw CodedException(
          "ERR_BT_PERMISSION",
          "Izin Bluetooth ditolak saat menghubungkan printer.",
          primaryErr
        )
      } catch (primaryErr: Throwable) {
        lastError = primaryErr
        closeQuietly(socket)
        socket = null

        try {
          val fallbackMethod = device.javaClass.getMethod(
            "createRfcommSocket",
            Int::class.javaPrimitiveType
          )
          val fallbackSocket = fallbackMethod.invoke(device, 1) as BluetoothSocket
          socket = fallbackSocket
          fallbackSocket.connect()
        } catch (fallbackErr: SecurityException) {
          closeQuietly(socket)
          throw CodedException(
            "ERR_BT_PERMISSION",
            "Izin Bluetooth ditolak saat menghubungkan printer.",
            fallbackErr
          )
        } catch (fallbackErr: Throwable) {
          lastError = fallbackErr
          closeQuietly(socket)
          socket = null
        }
      }

      val activeSocket = socket
      if (activeSocket == null || !activeSocket.isConnected) {
        closeQuietly(activeSocket)
        throw CodedException(
          "ERR_BT_CONNECT",
          "Gagal terhubung ke printer ($normalizedMac): ${lastError?.message ?: "Koneksi RFCOMM gagal"}",
          lastError
        )
      }

      val resolvedName = try {
        device.name?.takeIf { it.isNotBlank() } ?: DEFAULT_DEVICE_NAME
      } catch (_: SecurityException) {
        DEFAULT_DEVICE_NAME
      }

      bluetoothSocket = activeSocket
      connectedAddress = normalizedMac
      connectedName = resolvedName

      mapOf(
        "device_name" to resolvedName,
        "inner_mac_address" to normalizedMac
      )
    }
  }

  private fun writeBase64Data(base64Data: String): Boolean {
    if (base64Data.isBlank()) {
      throw CodedException(
        "ERR_BT_INVALID_DATA",
        "Data cetak kosong.",
        null
      )
    }

    val payloadBytes = try {
      Base64.decode(base64Data, Base64.DEFAULT)
    } catch (e: IllegalArgumentException) {
      throw CodedException(
        "ERR_BT_INVALID_DATA",
        "Data Base64 ESC/POS tidak valid.",
        e
      )
    }

    if (payloadBytes.isEmpty()) {
      throw CodedException(
        "ERR_BT_INVALID_DATA",
        "Data cetak kosong setelah dekode Base64.",
        null
      )
    }

    return synchronized(ioLock) {
      val socket = bluetoothSocket
      if (socket == null || !socket.isConnected) {
        closeSocketLocked()
        throw CodedException(
          "ERR_BT_NOT_CONNECTED",
          "Printer belum terhubung.",
          null
        )
      }

      try {
        val outputStream = socket.outputStream
        var offset = 0
        while (offset < payloadBytes.size) {
          val chunkLength = minOf(WRITE_CHUNK_SIZE, payloadBytes.size - offset)
          outputStream.write(payloadBytes, offset, chunkLength)
          outputStream.flush()
          offset += chunkLength
          if (offset < payloadBytes.size) {
            Thread.sleep(WRITE_CHUNK_DELAY_MS)
          }
        }
        true
      } catch (e: IOException) {
        closeSocketLocked()
        throw CodedException(
          "ERR_BT_WRITE",
          "Gagal mengirim data cetak ke printer: ${e.message ?: "Koneksi terputus"}",
          e
        )
      } catch (e: InterruptedException) {
        Thread.currentThread().interrupt()
        closeSocketLocked()
        throw CodedException(
          "ERR_BT_WRITE",
          "Pengiriman data cetak ke printer terganggu.",
          e
        )
      }
    }
  }

  private fun isSocketConnectedLocked(): Boolean {
    val socket = bluetoothSocket
    if (socket != null && socket.isConnected) {
      return true
    }
    if (socket != null) {
      closeSocketLocked()
    }
    return false
  }

  private fun closeSocketLocked() {
    val socket = bluetoothSocket
    bluetoothSocket = null
    connectedAddress = null
    connectedName = null
    if (socket != null) {
      try {
        socket.outputStream?.flush()
      } catch (_: Throwable) {
        // Ignore flush errors on closing socket.
      }
      closeQuietly(socket)
    }
  }

  private fun closeQuietly(socket: BluetoothSocket?) {
    if (socket == null) return
    try {
      socket.close()
    } catch (_: Throwable) {
      // Ignore close errors.
    }
  }

  companion object {
    private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private const val DEFAULT_DEVICE_NAME = "Bluetooth Printer"
    private const val WRITE_CHUNK_SIZE = 512
    private const val WRITE_CHUNK_DELAY_MS = 12L
  }
}
