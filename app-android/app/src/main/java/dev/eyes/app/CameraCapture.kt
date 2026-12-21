package dev.eyes.app

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import android.view.TextureView

/**
 * 相机采集：TextureView 预览 + 定时抓 JPEG 帧。
 *
 * 用 Camera2 而不是 CameraX，是为了守住"零第三方依赖"——依赖越少，
 * 在没有 Android Studio 的环境里越容易一次编过。
 *
 * 抓帧节奏由 intervalMs 控制（默认 1.5 秒一张），只在"举镜模式"下开启。
 */
class CameraCapture(
    private val context: Context,
    private val onJpeg: (ByteArray) -> Unit,
) {
    private val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager

    private var device: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var thread: HandlerThread? = null
    private var handler: Handler? = null
    private var cameraId: String? = null
    private var openToken = 0

    enum class Lens { BACK, FRONT }

    var lens: Lens = Lens.BACK
        private set

    var intervalMs: Long = 1500
    var onError: ((String) -> Unit)? = null

    @Volatile
    private var running = false

    val isRunning: Boolean get() = running

    /** 切换到另一个摄像头；目标摄像头不存在时返回 false，并保持当前选择。 */
    fun switchLens(): Boolean {
        val target = if (lens == Lens.BACK) Lens.FRONT else Lens.BACK
        if (findCamera(target, allowFallback = false) == null) return false
        lens = target
        return true
    }

    @SuppressLint("MissingPermission")
    fun start(preview: TextureView): Boolean {
        if (running) return true

        val id = findCamera(lens, allowFallback = lens == Lens.BACK) ?: run {
            onError?.invoke(if (lens == Lens.FRONT) "没有找到前置摄像头" else "没有找到后置摄像头")
            return false
        }
        cameraId = id
        val token = ++openToken

        val bg = HandlerThread("eyes-camera").also { it.start() }
        thread = bg
        val h = Handler(bg.looper)
        handler = h

        val size = pickSize(id) ?: Pair(1280, 720)
        val imageReader = ImageReader.newInstance(size.first, size.second, ImageFormat.JPEG, 2)
        reader = imageReader

        imageReader.setOnImageAvailableListener({ r ->
            val image = try {
                r.acquireLatestImage()
            } catch (t: Throwable) {
                null
            } ?: return@setOnImageAvailableListener
            try {
                val buffer = image.planes[0].buffer
                val bytes = ByteArray(buffer.remaining())
                buffer.get(bytes)
                onJpeg(bytes)
            } catch (t: Throwable) {
                onError?.invoke("取帧失败：${t.message}")
            } finally {
                image.close()
            }
        }, h)

        return try {
            running = true
            manager.openCamera(id, object : CameraDevice.StateCallback() {
                override fun onOpened(camera: CameraDevice) {
                    if (token != openToken) {
                        camera.close()
                        return
                    }
                    device = camera
                    createSession(camera, preview, imageReader.surface, h, token)
                }

                override fun onDisconnected(camera: CameraDevice) {
                    camera.close()
                    if (token != openToken) return
                    device = null
                    running = false
                }

                override fun onError(camera: CameraDevice, error: Int) {
                    camera.close()
                    if (token != openToken) return
                    device = null
                    running = false
                    onError?.invoke("相机错误码 $error")
                }
            }, h)
            true
        } catch (t: Throwable) {
            onError?.invoke("打开相机失败：${t.message}")
            stop()
            false
        }
    }

    private fun createSession(
        camera: CameraDevice,
        preview: TextureView,
        jpegSurface: Surface,
        h: Handler,
        token: Int,
    ) {
        try {
            val surfaces = mutableListOf<Surface>()
            val previewSurface = if (preview.isAvailable) Surface(preview.surfaceTexture) else null
            if (previewSurface != null) surfaces.add(previewSurface)
            surfaces.add(jpegSurface)

            @Suppress("DEPRECATION")
            camera.createCaptureSession(surfaces, object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(s: CameraCaptureSession) {
                    if (token != openToken || !running) {
                        s.close()
                        return
                    }
                    session = s
                    try {
                        val request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                            addTarget(jpegSurface)
                            if (previewSurface != null) addTarget(previewSurface)
                            set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                        }.build()
                        s.setRepeatingRequest(request, null, h)
                        scheduleNext()
                    } catch (t: Throwable) {
                        if (token == openToken) onError?.invoke("启动预览失败：${t.message}")
                    }
                }

                override fun onConfigureFailed(s: CameraCaptureSession) {
                    if (token == openToken) onError?.invoke("相机会话配置失败")
                }
            }, h)
        } catch (t: Throwable) {
            if (token == openToken) onError?.invoke("创建会话失败：${t.message}")
        }
    }

    private fun scheduleNext() {
        val h = handler ?: return
        if (!running) return
        h.removeCallbacks(tick)
        h.postDelayed(tick, intervalMs)
    }

    private val tick = Runnable { tickOnce() }

    private fun tickOnce() {
        if (!running) return
        try {
            val s = session
            val camera = device
            val target = reader?.surface
            if (s != null && camera != null && target != null) {
                val request = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE).apply {
                    addTarget(target)
                    set(CaptureRequest.JPEG_QUALITY, 70)
                }.build()
                s.capture(request, null, handler)
            }
        } catch (t: Throwable) {
            onError?.invoke("抓帧失败：${t.message}")
        }
        scheduleNext()
    }

    /** 立刻抓一张（不等下一个周期）。 */
    fun grabNow() {
        if (!running) return
        handler?.post { tickOnce() }
    }

    fun stop() {        running = false
        openToken += 1
        handler?.removeCallbacks(tick)
        try {
            session?.close()
        } catch (_: Throwable) {
        }
        session = null
        try {
            device?.close()
        } catch (_: Throwable) {
        }
        device = null
        try {
            reader?.close()
        } catch (_: Throwable) {
        }
        reader = null
        thread?.quitSafely()
        thread = null
        handler = null
    }

    private fun findCamera(target: Lens, allowFallback: Boolean): String? {
        return try {
            val ids = manager.cameraIdList
            val wanted = if (target == Lens.FRONT) {
                CameraCharacteristics.LENS_FACING_FRONT
            } else {
                CameraCharacteristics.LENS_FACING_BACK
            }
            ids.firstOrNull { id ->
                val facing = manager.getCameraCharacteristics(id)
                    .get(CameraCharacteristics.LENS_FACING)
                facing == wanted
            } ?: if (allowFallback) ids.firstOrNull() else null
        } catch (t: Throwable) {
            null
        }
    }

    private fun pickSize(id: String): Pair<Int, Int>? {
        return try {
            val map = manager.getCameraCharacteristics(id)
                .get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP) ?: return null
            val sizes = map.getOutputSizes(ImageFormat.JPEG) ?: return null
            // 长边控制在 1280 以内，够她看清，又不会把流量打爆
            val target = sizes
                .filter { maxOf(it.width, it.height) in 640..1280 }
                .minByOrNull { kotlin.math.abs(maxOf(it.width, it.height) - 960) }
            target?.let { Pair(it.width, it.height) } ?: sizes.minByOrNull { it.width * it.height }?.let {
                Pair(it.width, it.height)
            }
        } catch (t: Throwable) {
            null
        }
    }
}
