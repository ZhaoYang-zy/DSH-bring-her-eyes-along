package dev.eyes.app

import org.json.JSONArray
import org.json.JSONObject

/**
 * 通话客户端：把 WsClient 的原始帧翻译成「配对、说话、回话、音频」。
 * 协议与浏览器测试页保持一致，服务端只认这一套。
 */
class EyesClient(private val listener: Listener) {

    interface Listener {
        fun onState(state: String)
        fun onReady(sessionId: Int)
        fun onReply(text: String, latencyMs: Long)
        fun onAudio(pcm: ByteArray)
        fun onInterrupted()
        fun onProactive(text: String)
        fun onHeard(text: String)
        fun onSpeechStart()
        fun onSpeechEnd()
        fun onSettings(settings: JSONObject)
        fun onCatalog(personas: JSONArray, voices: JSONArray, activePersonaId: String)
        fun onCharacter(action: String)
        fun onLog(line: String)
    }

    private var ws: WsClient? = null
    private var audioSeq = 0

    @Volatile private var token: String = ""

    val isConnected: Boolean
        get() = ws != null

    fun connect(host: String, port: Int, token: String, secure: Boolean = false) {
        disconnect()
        this.token = token
        listener.onState(if (secure) "连接中（加密）…" else "连接中…")

        val client = WsClient(
            host = host,
            port = port,
            secure = secure,
            path = "/ws?token=" + java.net.URLEncoder.encode(token, "UTF-8"),
            listener = object : WsClient.Listener {
                override fun onOpen() {
                    val hello = JSONObject()
                        .put("type", "hello")
                        .put("token", token)
                        .put("client", JSONObject().put("name", "android").put("platform", "android"))
                    ws?.sendText(hello.toString())
                }

                override fun onText(text: String) = handleControl(text)

                override fun onBinary(data: ByteArray) = handleBinary(data)

                override fun onClose(code: Int, reason: String) {
                    listener.onState("已断开 ($code)")
                }

                override fun onError(error: Throwable) {
                    listener.onLog("连接错误：" + (error.message ?: error.javaClass.simpleName))
                    listener.onState("未连接")
                }
            }
        )
        ws = client
        client.connect()
    }

    private fun handleControl(text: String) {
        val json = try {
            JSONObject(text)
        } catch (t: Throwable) {
            listener.onLog("收到无法解析的消息")
            return
        }

        when (json.optString("type")) {
            "ready" -> {
                listener.onState("已连接 · 会话 " + json.optInt("sessionId"))
                listener.onReady(json.optInt("sessionId"))
                json.optJSONObject("settings")?.let { listener.onSettings(it) }
                emitCatalog(json)
            }
            "catalog" -> emitCatalog(json)
            "reply" -> listener.onReply(json.optString("text"), json.optLong("latencyMs"))
            "interrupted" -> listener.onInterrupted()
            "proactive" -> listener.onProactive(json.optString("text"))
            "heard" -> listener.onHeard(json.optString("text"))
            "speech_start" -> listener.onSpeechStart()
            "speech_end" -> listener.onSpeechEnd()
            "settings" -> json.optJSONObject("settings")?.let { listener.onSettings(it) }
            "character" -> {
                val action = json.optString("action", "")
                if (action.isNotBlank()) listener.onCharacter(action)
            }
            "error" -> listener.onLog("服务端错误：" + json.optString("message"))
            "pong" -> Unit
        }
    }

    private fun emitCatalog(json: JSONObject) {
        listener.onCatalog(
            json.optJSONArray("personas") ?: JSONArray(),
            json.optJSONArray("voices") ?: JSONArray(),
            json.optString("activePersonaId", ""),
        )
    }

    private fun handleBinary(data: ByteArray) {
        if (data.size < 5) return
        val tag = data[0].toInt()
        if (tag == TAG_AUDIO_PCM16) {
            listener.onAudio(data.copyOfRange(5, data.size))
        }
    }

    fun sendText(text: String) {
        val frame = JSONObject()
            .put("type", "text")
            .put("text", text)
            .put("seq", nextSeq())
        ws?.sendText(frame.toString())
    }

    fun sendAudio(pcm: ShortArray, length: Int) {        val client = ws ?: return
        val payload = ByteArray(length * 2)
        for (i in 0 until length) {
            val value = pcm[i].toInt()
            payload[i * 2] = (value and 0xff).toByte()
            payload[i * 2 + 1] = ((value shr 8) and 0xff).toByte()
        }
        client.sendBinary(packBinary(TAG_AUDIO_PCM16, nextSeq(), payload))
    }

    /** 发一张 JPEG 关键帧（给她看）。 */
    fun sendFrame(jpeg: ByteArray) {
        val client = ws ?: return
        client.sendBinary(packBinary(TAG_FRAME_JPEG, nextSeq(), jpeg))
    }

    /** 把设置改动推给服务端，服务端再广播给所有端。 */
    fun sendSettings(patch: JSONObject) {
        val frame = JSONObject().put("type", "settings").put("patch", patch)
        ws?.sendText(frame.toString())
    }

    /** 让服务端切换到指定人设；当前连接会收到新的 catalog。 */
    fun selectPersona(id: String) {
        val frame = JSONObject().put("type", "select-persona").put("id", id)
        ws?.sendText(frame.toString())
    }

    /** 我开口了，让她别说了。 */
    fun sendStop() {
        val frame = JSONObject().put("type", "stop")
        ws?.sendText(frame.toString())
    }

    fun disconnect() {
        ws?.close()
        ws = null
    }

    private fun nextSeq(): Int {
        audioSeq += 1
        if (audioSeq < 0) audioSeq = 1
        return audioSeq
    }

    private fun packBinary(tag: Int, seq: Int, payload: ByteArray): ByteArray {
        val out = ByteArray(5 + payload.size)
        out[0] = tag.toByte()
        out[1] = (seq and 0xff).toByte()
        out[2] = ((seq shr 8) and 0xff).toByte()
        out[3] = ((seq shr 16) and 0xff).toByte()
        out[4] = ((seq shr 24) and 0xff).toByte()
        System.arraycopy(payload, 0, out, 5, payload.size)
        return out
    }

    companion object {
        const val TAG_AUDIO_PCM16 = 1
        const val TAG_FRAME_JPEG = 2
    }
}
