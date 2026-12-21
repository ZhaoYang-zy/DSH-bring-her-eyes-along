package dev.eyes.app

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * 配对：把 6 位码换成长期 token。
 * 用 HttpURLConnection，不加 OkHttp——这个请求一辈子只发几次。
 */
object Pairing {

    data class Result(val ok: Boolean, val token: String?, val message: String?)

    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "eyes-pair").apply { isDaemon = true }
    }

    fun pair(host: String, port: Int, code: String, deviceName: String, secure: Boolean = false, callback: (Result) -> Unit) {
        executor.execute {
            val scheme = if (secure) "https" else "http"
            val targetUrl = "$scheme://$host:$port/api/pair"
            val result = try {
                val url = URL(targetUrl)
                val connection = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 20000
                    readTimeout = 20000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }

                val body = JSONObject()
                    .put("code", code)
                    .put("device", JSONObject().put("name", deviceName).put("platform", "android"))
                    .toString()

                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }

                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                val json = try {
                    JSONObject(text)
                } catch (t: Throwable) {
                    JSONObject()
                }

                if (status in 200..299 && json.optBoolean("ok")) {
                    Result(true, json.optString("token"), null)
                } else {
                    Result(false, null, json.optString("error", "HTTP $status"))
                }
            } catch (t: Throwable) {
                val reason = t.message ?: t.javaClass.simpleName
                Result(false, null, "$reason（$targetUrl）")
            }

            callback(result)
        }
    }
}
