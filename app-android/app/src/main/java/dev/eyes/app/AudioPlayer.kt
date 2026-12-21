package dev.eyes.app

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack

/**
 * 播放她的话：流式 PCM16 直接写进 AudioTrack。
 * 暂时不做抖动缓冲，先跑通；网络抖动明显了再加。
 */
class AudioPlayer {

    private var track: AudioTrack? = null

    val isStarted: Boolean get() = track != null

    fun start(): Boolean {
        if (track != null) return true

        val minBuffer = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuffer <= 0) return false

        val player = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
            )
            .setBufferSizeInBytes(maxOf(minBuffer * 2, SAMPLE_RATE / 5 * 2))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()

        if (player.state != AudioTrack.STATE_INITIALIZED) {
            player.release()
            return false
        }

        player.play()
        track = player
        return true
    }

    fun write(data: ShortArray, length: Int) {
        val player = track ?: return
        player.write(data, 0, length)
    }

    fun write(pcm: ByteArray) {
        if (pcm.size < 2) return
        val samples = ShortArray(pcm.size / 2)
        for (i in samples.indices) {
            val lo = pcm[i * 2].toInt() and 0xff
            val hi = pcm[i * 2 + 1].toInt()
            samples[i] = ((hi shl 8) or lo).toShort()
        }
        write(samples, samples.size)
    }

    /** 打断：立刻清空还没播的缓冲。 */
    fun flush() {
        val player = track ?: return
        try {
            player.pause()
            player.flush()
            player.play()
        } catch (_: Throwable) {
        }
    }

    fun stop() {
        try {
            track?.stop()
        } catch (_: Throwable) {
        }
        try {
            track?.release()
        } catch (_: Throwable) {
        }
        track = null
    }

    companion object {
        const val SAMPLE_RATE = 16000
    }
}
