package dev.eyes.app

import java.io.InputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/**
 * 极简 WebSocket 客户端（RFC 6455），只实现我们需要的部分。
 * 不引 OkHttp：少一个依赖，就少一类第一次编译时的问题。
 */
class WsClient(
    private val host: String,
    private val port: Int,
    private val path: String,
    private val secure: Boolean = false,
    private val listener: Listener,
) {
    interface Listener {
        fun onOpen()
        fun onText(text: String)
        fun onBinary(data: ByteArray)
        fun onClose(code: Int, reason: String)
        fun onError(error: Throwable)
    }

    @Volatile private var socket: Socket? = null
    @Volatile private var output: java.io.OutputStream? = null
    @Volatile private var closed = false

    private val random = SecureRandom()
    private val sendLock = Any()

    /** 所有 socket 写都排到这一条线程，UI 线程只负责入队。 */
    private val sender = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "eyes-sender").apply { isDaemon = true }
    }

    fun connect() {
        thread(name = "eyes-ws", isDaemon = true) {
            try {
                val sock = openSocket()
                sock.tcpNoDelay = true
                socket = sock

                val key = ByteArray(16).also { random.nextBytes(it) }
                val request = buildString {
                    append("GET ").append(path).append(" HTTP/1.1\r\n")
                    append("Host: ").append(host).append(':').append(port).append("\r\n")
                    append("Upgrade: websocket\r\n")
                    append("Connection: Upgrade\r\n")
                    append("Sec-WebSocket-Key: ").append(Base64.getEncoder().encodeToString(key)).append("\r\n")
                    append("Sec-WebSocket-Version: 13\r\n\r\n")
                }
                val out = sock.getOutputStream()
                out.write(request.toByteArray(Charsets.US_ASCII))
                out.flush()
                output = out

                val input = sock.getInputStream()
                val header = readHeaders(input)
                if (!header.startsWith("HTTP/1.1 101")) {
                    throw IllegalStateException("handshake rejected: ${header.lineSequence().firstOrNull()}")
                }

                listener.onOpen()
                readLoop(input)
            } catch (t: Throwable) {
                if (!closed) listener.onError(t)
                close(1006, "socket error")
            }
        }
    }

    /** 明文用 Socket，wss 用带主机名校验的 SSLSocket（Tailscale serve 的证书是有效的）。 */
    private fun openSocket(): Socket {
        if (!secure) {
            return Socket().apply { connect(InetSocketAddress(host, port), 8000) }
        }
        val factory = javax.net.ssl.SSLSocketFactory.getDefault() as javax.net.ssl.SSLSocketFactory
        val ssl = factory.createSocket() as javax.net.ssl.SSLSocket
        ssl.sslParameters = ssl.sslParameters.also { it.endpointIdentificationAlgorithm = "HTTPS" }
        ssl.connect(InetSocketAddress(host, port), 8000)
        ssl.startHandshake()
        return ssl
    }

    private fun readHeaders(input: InputStream): String {
        val buffer = StringBuilder()
        while (buffer.length < 8192) {
            val b = input.read()
            if (b < 0) throw IllegalStateException("connection closed during handshake")
            buffer.append(b.toChar())
            if (buffer.endsWith("\r\n\r\n")) break
        }
        return buffer.toString()
    }

    private fun readLoop(input: InputStream) {
        val fragment = java.io.ByteArrayOutputStream()
        var fragmentOpcode = 0

        while (!closed) {
            val head0 = input.read()
            if (head0 < 0) break
            val head1 = input.read()
            if (head1 < 0) break

            val fin = (head0 and 0x80) != 0
            val opcode = head0 and 0x0f
            val masked = (head1 and 0x80) != 0
            var length = (head1 and 0x7f).toLong()

            if (length == 126L) {
                val ext = ByteArray(2)
                readFully(input, ext)
                length = ((ext[0].toInt() and 0xff) shl 8 or (ext[1].toInt() and 0xff)).toLong()
            } else if (length == 127L) {
                val ext = ByteArray(8)
                readFully(input, ext)
                length = 0
                for (byte in ext) length = (length shl 8) or (byte.toLong() and 0xff)
            }

            val mask = if (masked) ByteArray(4).also { readFully(input, it) } else null
            if (length > MAX_FRAME) throw IllegalStateException("frame too large: $length")
            val payload = ByteArray(length.toInt())
            readFully(input, payload)
            if (mask != null) {
                for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
            }

            when (opcode) {
                0x9 -> sendFrame(0xA, payload)          // ping -> pong
                0xA -> Unit                            // pong
                0x8 -> {                               // close
                    val code = if (payload.size >= 2) ((payload[0].toInt() and 0xff) shl 8) or (payload[1].toInt() and 0xff) else 1000
                    val reason = if (payload.size > 2) String(payload, 2, payload.size - 2, Charsets.UTF_8) else ""
                    closed = true
                    listener.onClose(code, reason)
                    return
                }
                0x0 -> {                               // continuation
                    fragment.write(payload)
                    if (fin) {
                        emit(fragmentOpcode, fragment.toByteArray())
                        fragment.reset()
                        fragmentOpcode = 0
                    }
                }
                0x1, 0x2 -> {
                    if (!fin) {
                        fragmentOpcode = opcode
                        fragment.reset()
                        fragment.write(payload)
                    } else {
                        emit(opcode, payload)
                    }
                }
            }
        }
        if (!closed) {
            closed = true
            listener.onClose(1000, "closed")
        }
    }

    private fun emit(opcode: Int, payload: ByteArray) {
        if (opcode == 0x1) listener.onText(String(payload, Charsets.UTF_8)) else listener.onBinary(payload)
    }

    private fun readFully(input: InputStream, target: ByteArray) {
        var offset = 0
        while (offset < target.size) {
            val read = input.read(target, offset, target.size - offset)
            if (read < 0) throw IllegalStateException("unexpected end of stream")
            offset += read
        }
    }

    fun sendText(text: String) = sendFrame(0x1, text.toByteArray(Charsets.UTF_8))

    fun sendBinary(data: ByteArray) = sendFrame(0x2, data)

    /**
     * 只组帧，不写 socket。写入统一交给 eyes-sender：
     * sendText/sendSettings 可能从 UI 线程调用，直接写会抛
     * NetworkOnMainThreadException。
     */
    private fun sendFrame(opcode: Int, payload: ByteArray): Boolean {
        if (closed) return false
        val out = output ?: return false
        val frame = encodeFrame(opcode, payload)
        return try {
            sender.execute {
                synchronized(sendLock) {
                    try {
                        out.write(frame)
                        out.flush()
                    } catch (t: Throwable) {
                        listener.onError(t)
                    }
                }
            }
            true
        } catch (t: Throwable) {
            listener.onError(t)
            false
        }
    }

    private fun encodeFrame(opcode: Int, payload: ByteArray): ByteArray {
        val mask = ByteArray(4).also { random.nextBytes(it) }
        val header = java.io.ByteArrayOutputStream()

        header.write(0x80 or opcode)
        when {
            payload.size < 126 -> header.write(0x80 or payload.size)
            payload.size < 65536 -> {
                header.write(0x80 or 126)
                header.write((payload.size shr 8) and 0xff)
                header.write(payload.size and 0xff)
            }
            else -> {
                header.write(0x80 or 127)
                for (shift in 56 downTo 0 step 8) header.write(((payload.size.toLong() shr shift) and 0xff).toInt())
            }
        }
        header.write(mask)

        val masked = ByteArray(payload.size)
        for (i in payload.indices) masked[i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
        return header.toByteArray() + masked
    }

    fun close(code: Int = 1000, reason: String = "") {
        if (closed) return
        closed = true
        val out = output
        val body = java.io.ByteArrayOutputStream()
        body.write((code shr 8) and 0xff)
        body.write(code and 0xff)
        body.write(reason.toByteArray(Charsets.UTF_8))
        val frame = encodeFrame(0x8, body.toByteArray())
        try {
            sender.execute {
                synchronized(sendLock) {
                    if (out != null) {
                        try {
                            out.write(frame)
                            out.flush()
                        } catch (_: Throwable) {
                        }
                    }
                }
                try {
                    socket?.close()
                } catch (_: Throwable) {
                }
                sender.shutdown()
            }
        } catch (_: Throwable) {
            try {
                socket?.close()
            } catch (_: Throwable) {
            }
        }
        listener.onClose(code, reason)
    }

    companion object {
        private const val MAX_FRAME = 8 * 1024 * 1024
    }
}
