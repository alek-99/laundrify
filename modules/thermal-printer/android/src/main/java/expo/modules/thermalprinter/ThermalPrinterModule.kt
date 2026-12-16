package expo.modules.thermalprinter

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.os.Build
import android.util.Base64
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

class ThermalPrinterModule : Module() {
  private val ioLock = Any()
  private val receiverLock = Any()
  private val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val connectSessionToken = AtomicLong(0L)

  @Volatile
  private var bluetoothSocket: BluetoothSocket? = null

  @Volatile
  private var connectingSocket: BluetoothSocket? = null

  @Volatile
  private var connectedAddress: String? = null

  @Volatile
  private var connectedName: String? = null

  private var registeredReceiverContext: Context? = null

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val bluetoothStateReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val action = intent?.action ?: return
      when (action) {
        BluetoothAdapter.ACTION_STATE_CHANGED -> {
          val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
          if (state == BluetoothAdapter.STATE_OFF || state == BluetoothAdapter.STATE_TURNING_OFF) {
            abortAndCloseAsync()
          }
        }
        BluetoothDevice.ACTION_ACL_DISCONNECTED -> {
          val device: BluetoothDevice? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
          } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
          }
          val disconnectedMac = device?.address ?: return
          val currentMac = connectedAddress
          if (currentMac != null && disconnectedMac.equals(currentMac, ignoreCase = true)) {
            abortAndCloseIfAddressMatchesAsync(disconnectedMac)
          }
        }
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("ThermalPrinter")

    OnCreate {
      registerBluetoothReceiver()
    }

    AsyncFunction<Boolean>("isBluetoothSupported") {
      getBluetoothAdapter() != null
    }

    AsyncFunction<Boolean>("isBluetoothEnabled") {
      getBluetoothAdapter()?.isEnabled == true
    }

    AsyncFunction("getBondedDevices").Coroutine<List<Map<String, String>>> {
      withContext(Dispatchers.IO) {
        fetchBondedDevices()
      }
    }

    AsyncFunction("connectPrinter") Coroutine { macAddress: String ->
      withContext(Dispatchers.IO) {
        connectToDevice(macAddress)
      }
    }

    AsyncFunction("isPrinterConnected").Coroutine<Boolean> {
      withContext(Dispatchers.IO) {
        synchronized(ioLock) {
          isSocketConnectedLocked()
        }
      }
    }

    AsyncFunction("getConnectedPrinterAddress").Coroutine<String?> {
      withContext(Dispatchers.IO) {
        synchronized(ioLock) {
          if (isSocketConnectedLocked()) connectedAddress else null
        }
      }
    }

    AsyncFunction("disconnectPrinter").Coroutine<Unit> {
      withContext(Dispatchers.IO) {
        disconnectInternal()
      }
    }

    AsyncFunction("writeBase64") Coroutine { base64Data: String ->
      withContext(Dispatchers.IO) {
        writeBase64Data(base64Data)
      }
    }

    AsyncFunction("writeImageBase64") Coroutine { base64Data: String, maxWidth: Int ->
      withContext(Dispatchers.IO) {
        writeImageBase64Data(base64Data, maxWidth)
      }
    }

    OnDestroy {
      unregisterBluetoothReceiver()
      abortAndCloseAsync()
    }
  }

  private fun registerBluetoothReceiver() {
    synchronized(receiverLock) {
      if (registeredReceiverContext != null) return
      val appCtx = appContext.reactContext?.applicationContext ?: return
      val filter = IntentFilter().apply {
        addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
        addAction(BluetoothAdapter.ACTION_STATE_CHANGED)
      }
      try {
        ContextCompat.registerReceiver(
          appCtx,
          bluetoothStateReceiver,
          filter,
          ContextCompat.RECEIVER_EXPORTED
        )
        registeredReceiverContext = appCtx
      } catch (_: Throwable) {
        // Ignore broadcast receiver registration failure if environment forbids it.
      }
    }
  }

  private fun unregisterBluetoothReceiver() {
    synchronized(receiverLock) {
      val appCtx = registeredReceiverContext ?: return
      registeredReceiverContext = null
      try {
        appCtx.unregisterReceiver(bluetoothStateReceiver)
      } catch (_: Throwable) {
        // Ignore if receiver was already unregistered.
      }
    }
  }

  private fun abortAndCloseAsync() {
    connectSessionToken.incrementAndGet()
    val pendingSocket = connectingSocket
    val activeSocket = bluetoothSocket
    connectingSocket = null
    cleanupScope.launch(NonCancellable) {
      closeQuietly(pendingSocket)
      closeQuietly(activeSocket)
      synchronized(ioLock) {
        closeSocketLocked()
      }
    }
  }

  private fun abortAndCloseIfAddressMatchesAsync(targetMac: String) {
    cleanupScope.launch(NonCancellable) {
      val currentSocket = bluetoothSocket
      if (connectedAddress?.equals(targetMac, ignoreCase = true) == true) {
        closeQuietly(currentSocket)
      }
      synchronized(ioLock) {
        if (connectedAddress?.equals(targetMac, ignoreCase = true) == true) {
          closeSocketLocked()
        }
      }
    }
  }

  private fun disconnectInternal() {
    connectSessionToken.incrementAndGet()
    val pendingSocket = connectingSocket
    val activeSocket = bluetoothSocket
    connectingSocket = null
    closeQuietly(pendingSocket)
    closeQuietly(activeSocket)
    synchronized(ioLock) {
      closeSocketLocked()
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
    registerBluetoothReceiver()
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

    val myToken = connectSessionToken.incrementAndGet()
    // Abort any hung in-flight connect attempt so this explicit connect does not wait up to 24s.
    closeQuietly(connectingSocket)

    return synchronized(ioLock) {
      if (connectSessionToken.get() != myToken) {
        throw CodedException(
          "ERR_BT_CONNECT",
          "Koneksi printer dibatalkan.",
          null
        )
      }

      // Always establish a fresh RFCOMM socket on explicit connectPrinter rather than
      // returning a potentially dead cached socket whose remote printer was powered off.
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
        try {
          if (connectSessionToken.get() != myToken) {
            throw CodedException("ERR_BT_CONNECT", "Koneksi printer dibatalkan.", null)
          }
          val primarySocket = device.createRfcommSocketToServiceRecord(SPP_UUID)
          socket = primarySocket
          connectingSocket = primarySocket
          if (connectSessionToken.get() != myToken) {
            closeQuietly(primarySocket)
            throw CodedException("ERR_BT_CONNECT", "Koneksi printer dibatalkan.", null)
          }
          primarySocket.connect()
        } catch (primaryErr: CodedException) {
          closeQuietly(socket)
          throw primaryErr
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
          connectingSocket = null

          if (connectSessionToken.get() == myToken && getBluetoothAdapter()?.isEnabled == true) {
            try {
              val fallbackMethod = device.javaClass.getMethod(
                "createRfcommSocket",
                Int::class.javaPrimitiveType
              )
              val fallbackSocket = fallbackMethod.invoke(device, 1) as BluetoothSocket
              socket = fallbackSocket
              connectingSocket = fallbackSocket
              if (connectSessionToken.get() != myToken) {
                closeQuietly(fallbackSocket)
                throw CodedException("ERR_BT_CONNECT", "Koneksi printer dibatalkan.", null)
              }
              fallbackSocket.connect()
            } catch (fallbackErr: CodedException) {
              closeQuietly(socket)
              throw fallbackErr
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
        }
      } finally {
        connectingSocket = null
      }

      val activeSocket = socket
      if (connectSessionToken.get() != myToken) {
        closeQuietly(activeSocket)
        throw CodedException(
          "ERR_BT_CONNECT",
          "Koneksi printer dibatalkan.",
          null
        )
      }

      if (getBluetoothAdapter()?.isEnabled != true) {
        closeQuietly(activeSocket)
        throw CodedException(
          "ERR_BT_OFF",
          "Bluetooth HP dalam keadaan mati. Nyalakan Bluetooth terlebih dahulu.",
          null
        )
      }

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

    return writeBytesToSocket(payloadBytes)
  }

  private fun writeImageBase64Data(base64Data: String, maxWidth: Int): Boolean {
    val trimmed = base64Data.trim()
    if (trimmed.isEmpty()) {
      throw CodedException(
        "ERR_BT_INVALID_DATA",
        "Data gambar logo kosong.",
        null
      )
    }

    val cleanBase64 = trimmed.replace(DATA_URI_PREFIX_REGEX, "")
    val imageBytes = try {
      Base64.decode(cleanBase64, Base64.DEFAULT)
    } catch (e: IllegalArgumentException) {
      throw CodedException(
        "ERR_BT_INVALID_DATA",
        "Data Base64 gambar logo tidak valid.",
        e
      )
    }

    if (imageBytes.isEmpty()) {
      throw CodedException(
        "ERR_BT_INVALID_DATA",
        "Data gambar logo kosong setelah dekode Base64.",
        null
      )
    }

    val decodedBitmap = BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size)
      ?: throw CodedException(
        "ERR_BT_INVALID_DATA",
        "Format gambar logo tidak didukung (gunakan PNG/JPG yang valid).",
        null
      )

    val targetMaxWidth = maxWidth.coerceIn(MIN_IMAGE_WIDTH, MAX_IMAGE_WIDTH)
    var scaledBitmap: Bitmap? = null

    val rasterBytes = try {
      val workingBitmap = scaleBitmapForThermal(decodedBitmap, targetMaxWidth, MAX_IMAGE_HEIGHT)
      if (workingBitmap !== decodedBitmap) {
        scaledBitmap = workingBitmap
      }
      convertBitmapToEscPosRaster(workingBitmap)
    } finally {
      scaledBitmap?.recycle()
      decodedBitmap.recycle()
    }

    return writeBytesToSocket(rasterBytes)
  }

  private fun scaleBitmapForThermal(
    source: Bitmap,
    maxWidth: Int,
    maxHeight: Int
  ): Bitmap {
    val srcWidth = source.width.coerceAtLeast(1)
    val srcHeight = source.height.coerceAtLeast(1)

    val widthRatio = if (srcWidth > maxWidth) maxWidth.toFloat() / srcWidth.toFloat() else 1f
    val heightRatio = if (srcHeight > maxHeight) maxHeight.toFloat() / srcHeight.toFloat() else 1f
    val scale = minOf(widthRatio, heightRatio)

    if (scale >= 1f) {
      return source
    }

    val targetWidth = (srcWidth * scale).toInt().coerceAtLeast(1)
    val targetHeight = (srcHeight * scale).toInt().coerceAtLeast(1)
    return Bitmap.createScaledBitmap(source, targetWidth, targetHeight, true)
  }

  /**
   * Mengonversi Bitmap menjadi perintah raster ESC/POS 1-bit monochrome (`GS v 0`, m=0)
   * dengan komposisi alpha di atas latar putih dan rata tengah.
   */
  private fun convertBitmapToEscPosRaster(bitmap: Bitmap): ByteArray {
    val width = bitmap.width
    val height = bitmap.height
    val widthBytes = (width + 7) / 8

    val pixels = IntArray(width * height)
    bitmap.getPixels(pixels, 0, width, 0, 0, width, height)

    val out = ByteArrayOutputStream(widthBytes * height + 20)
    // ESC @ (init), ESC a 1 (center align)
    out.write(byteArrayOf(0x1B, 0x40, 0x1B, 0x61, 0x01))
    // GS v 0 m xL xH yL yH (m = 0 normal mode)
    out.write(
      byteArrayOf(
        0x1D,
        0x76,
        0x30,
        0x00,
        (widthBytes and 0xFF).toByte(),
        ((widthBytes ushr 8) and 0xFF).toByte(),
        (height and 0xFF).toByte(),
        ((height ushr 8) and 0xFF).toByte()
      )
    )

    for (y in 0 until height) {
      val rowOffset = y * width
      for (byteIndex in 0 until widthBytes) {
        var sliceByte = 0
        val startX = byteIndex * 8
        for (bit in 0 until 8) {
          val x = startX + bit
          if (x < width) {
            val pixel = pixels[rowOffset + x]
            val alpha = Color.alpha(pixel)
            val r = (Color.red(pixel) * alpha + 255 * (255 - alpha)) / 255
            val g = (Color.green(pixel) * alpha + 255 * (255 - alpha)) / 255
            val b = (Color.blue(pixel) * alpha + 255 * (255 - alpha)) / 255
            val luminance = (0.299 * r + 0.587 * g + 0.114 * b).toInt()
            if (luminance < MONOCHROME_LUMINANCE_THRESHOLD) {
              sliceByte = sliceByte or (0x80 ushr bit)
            }
          }
        }
        out.write(sliceByte)
      }
    }

    // Line feed + reset align left
    out.write(byteArrayOf(0x0A, 0x1B, 0x61, 0x00))
    return out.toByteArray()
  }

  private fun writeBytesToSocket(payloadBytes: ByteArray): Boolean {
    return synchronized(ioLock) {
      val adapter = getBluetoothAdapter()
      if (adapter == null || !adapter.isEnabled) {
        closeSocketLocked()
        throw CodedException(
          "ERR_BT_OFF",
          "Bluetooth HP dalam keadaan mati. Nyalakan Bluetooth terlebih dahulu.",
          null
        )
      }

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
    val adapter = getBluetoothAdapter()
    if (adapter == null || !adapter.isEnabled) {
      closeSocketLocked()
      return false
    }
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
    private val DATA_URI_PREFIX_REGEX = Regex("^data:image/[^;]+;base64,", RegexOption.IGNORE_CASE)
    private const val DEFAULT_DEVICE_NAME = "Bluetooth Printer"
    private const val WRITE_CHUNK_SIZE = 512
    private const val WRITE_CHUNK_DELAY_MS = 12L
    private const val MIN_IMAGE_WIDTH = 64
    private const val MAX_IMAGE_WIDTH = 576
    private const val MAX_IMAGE_HEIGHT = 512
    private const val MONOCHROME_LUMINANCE_THRESHOLD = 160
  }
}
