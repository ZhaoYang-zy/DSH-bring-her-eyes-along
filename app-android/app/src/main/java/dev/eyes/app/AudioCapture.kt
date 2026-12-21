package dev.eyes.app

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import kotlin.concurrent.thread

/**
 * 麦克风采集：16 kHz / 单声道 / PCM16。
 * 关掉系统 AEC 和降噪之前先开着——免提时能少一层麻烦。
 */
class AudioCapture(private val onPcm: (ShortArray, Int) -> Unit) {

    private var record: AudioRecord? = null
    private var worker: Thread? = null

    @Volatile private var running = false

    val isRunning: Boolean get() = running

    @SuppressLint("MissingPermission")
    fun start(): Boolean {
        if (running) return true

        val minBuffer = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuffer <= 0) return false

        val bufferSize = maxOf(minBuffer * 2, SAMPLE_RATE / 5 * 2)
        val recorder = AudioRecord(
            MediaRecorder.AudioSource.VOICE_COMMUNICATION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferSize
        )
        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder.release()
            return false
        }

        record = recorder
        running = true
        recorder.startRecording()

        worker = thread(name = "eyes-mic", isDaemon = true) {
            val chunk = ShortArray(SAMPLE_RATE / 50) // 20 ms
            while (running) {
                val read = recorder.read(chunk, 0, chunk.size)
                if (read > 0) onPcm(chunk, read)
            }
        }
        return true
    }

    fun stop() {
        running = false
        try {
            record?.stop()
        } catch (_: Throwable) {
        }
        try {
            record?.release()
        } catch (_: Throwable) {
        }
        record = null
        worker = null
    }

    companion object {
        const val SAMPLE_RATE = 16000
    }
}
