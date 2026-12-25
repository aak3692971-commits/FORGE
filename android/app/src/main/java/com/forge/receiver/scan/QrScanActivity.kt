package com.forge.receiver.scan

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.media.ImageReader
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.Window
import android.widget.FrameLayout
import android.widget.TextView
import com.forge.receiver.ui.Palette
import com.forge.receiver.ui.dp
import com.forge.receiver.ui.label
import com.forge.receiver.ui.roundedBg
import com.forge.receiver.ui.styledButton
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import java.util.EnumMap
import java.util.concurrent.atomic.AtomicBoolean

/** Scans the pairing QR shown by FORGE on the PC and returns the decoded forge://pair link. */
class QrScanActivity : Activity() {
    private lateinit var texture: TextureView
    private lateinit var hint: TextView
    private var thread: HandlerThread? = null
    private var handler: Handler? = null
    private var camera: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var previewWidth = 1280
    private var previewHeight = 720
    private val finished = AtomicBoolean(false)
    private val decoder = MultiFormatReader().apply {
        setHints(EnumMap<DecodeHintType, Any>(DecodeHintType::class.java).apply {
            put(DecodeHintType.POSSIBLE_FORMATS, listOf(BarcodeFormat.QR_CODE))
            put(DecodeHintType.TRY_HARDER, true)
        })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        val root = FrameLayout(this).apply { setBackgroundColor(0xFF000000.toInt()) }
        texture = TextureView(this)
        root.addView(texture, FrameLayout.LayoutParams(-1, -1))
        root.addView(View(this).apply {
            background = roundedBg(this@QrScanActivity, 0x00000000, 24, Palette.EMBER)
        }, FrameLayout.LayoutParams(dp(250), dp(250), Gravity.CENTER))
        hint = label(this, "Point the camera at the QR code in FORGE on your PC (Remote Play).", 15f, Palette.TEXT).apply {
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(16), dp(24), dp(16))
            setBackgroundColor(0xB30B0C0E.toInt())
        }
        root.addView(hint, FrameLayout.LayoutParams(-1, -2, Gravity.TOP))
        root.addView(styledButton(this, "Cancel", false) { finish() }, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM).apply {
            setMargins(dp(24), dp(24), dp(24), dp(32))
        })
        setContentView(root)
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_CAMERA)
        }
    }

    override fun onResume() {
        super.onResume()
        thread = HandlerThread("forge-qr").also { it.start(); handler = Handler(it.looper) }
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return
        if (texture.isAvailable) openCamera() else texture.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) = openCamera()
            override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) = applyTransform(w, h)
            override fun onSurfaceTextureDestroyed(st: SurfaceTexture) = true
            override fun onSurfaceTextureUpdated(st: SurfaceTexture) = Unit
        }
    }

    override fun onPause() {
        closeCamera()
        thread?.quitSafely()
        thread = null
        handler = null
        super.onPause()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_CAMERA) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            if (texture.isAvailable) openCamera()
        } else {
            hint.text = "Camera permission is needed to scan the QR code. You can also paste the pairing link instead."
        }
    }

    private fun openCamera() {
        val h = handler ?: return
        if (camera != null) return
        try {
            val manager = getSystemService(CAMERA_SERVICE) as CameraManager
            val id = manager.cameraIdList.firstOrNull {
                manager.getCameraCharacteristics(it).get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
            } ?: manager.cameraIdList.firstOrNull() ?: run {
                hint.text = "This device has no camera. Paste the pairing link instead."
                return
            }
            val map = manager.getCameraCharacteristics(id).get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            val size = map?.getOutputSizes(ImageFormat.YUV_420_888)
                ?.filter { it.width <= 1280 && it.height <= 960 && (it.width * 9 == it.height * 16 || it.width * 3 == it.height * 4) }
                ?.maxByOrNull { it.width * it.height }
            if (size != null) { previewWidth = size.width; previewHeight = size.height }
            reader = ImageReader.newInstance(previewWidth, previewHeight, ImageFormat.YUV_420_888, 2).also { r ->
                r.setOnImageAvailableListener({ ir -> decodeLatest(ir) }, h)
            }
            @Suppress("MissingPermission")
            manager.openCamera(id, object : CameraDevice.StateCallback() {
                override fun onOpened(device: CameraDevice) { camera = device; startPreview(device, h) }
                override fun onDisconnected(device: CameraDevice) { device.close(); camera = null }
                override fun onError(device: CameraDevice, error: Int) {
                    device.close(); camera = null
                    runOnUiThread { hint.text = "The camera could not be opened. Paste the pairing link instead." }
                }
            }, h)
        } catch (e: Exception) {
            hint.text = "The camera is unavailable: ${e.message}"
        }
    }

    private fun startPreview(device: CameraDevice, h: Handler) {
        try {
            val st = texture.surfaceTexture ?: return
            st.setDefaultBufferSize(previewWidth, previewHeight)
            runOnUiThread { applyTransform(texture.width, texture.height) }
            val previewSurface = Surface(st)
            val readerSurface = reader?.surface ?: return
            val request = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                addTarget(previewSurface); addTarget(readerSurface)
                set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
            }
            @Suppress("DEPRECATION")
            device.createCaptureSession(listOf(previewSurface, readerSurface), object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(s: CameraCaptureSession) {
                    if (camera == null) return
                    session = s
                    try { s.setRepeatingRequest(request.build(), null, h) } catch (_: Exception) {}
                }
                override fun onConfigureFailed(s: CameraCaptureSession) {
                    runOnUiThread { hint.text = "The camera preview could not start." }
                }
            }, h)
        } catch (_: Exception) {
            runOnUiThread { hint.text = "The camera preview could not start." }
        }
    }

    /** The buffer arrives landscape; fill the portrait view without stretching. */
    private fun applyTransform(viewW: Int, viewH: Int) {
        if (viewW == 0 || viewH == 0) return
        val bufferW = previewHeight.toFloat()
        val bufferH = previewWidth.toFloat()
        val scale = maxOf(viewW / bufferW, viewH / bufferH)
        val matrix = Matrix()
        matrix.setScale(bufferW * scale / viewW, bufferH * scale / viewH, viewW / 2f, viewH / 2f)
        texture.setTransform(matrix)
    }

    private fun decodeLatest(r: ImageReader) {
        val image = try { r.acquireLatestImage() } catch (_: Exception) { null } ?: return
        try {
            if (finished.get()) return
            val plane = image.planes[0]
            val w = image.width
            val h = image.height
            val rowStride = plane.rowStride
            val data = ByteArray(rowStride * h)
            plane.buffer.get(data, 0, minOf(data.size, plane.buffer.remaining()))
            val source = PlanarYUVLuminanceSource(data, rowStride, h, 0, 0, w, h, false)
            val text = try {
                decoder.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
            } catch (_: NotFoundException) { null } finally { decoder.reset() }
            if (text != null && text.startsWith("forge://pair?") && finished.compareAndSet(false, true)) {
                runOnUiThread {
                    setResult(RESULT_OK, Intent().putExtra(EXTRA_LINK, text))
                    finish()
                }
            }
        } catch (_: Exception) {
        } finally {
            image.close()
        }
    }

    private fun closeCamera() {
        try { session?.close() } catch (_: Exception) {}
        try { camera?.close() } catch (_: Exception) {}
        try { reader?.close() } catch (_: Exception) {}
        session = null; camera = null; reader = null
    }

    companion object {
        const val EXTRA_LINK = "link"
        private const val REQ_CAMERA = 41
    }
}
