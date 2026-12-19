package xyz.rassvet.studio.mobile

import com.pedro.encoder.Frame
import com.pedro.encoder.input.audio.GetMicrophoneData
import com.pedro.encoder.input.sources.audio.AudioSource
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/** Produces AAC input without opening, asking permission for or recording a microphone. */
internal class SilentFeed : AudioSource() {
    private var worker: ScheduledExecutorService? = null
    private val chimeAt = java.util.concurrent.atomic.AtomicLong(-1)
    @Volatile var chimeEnabled = false
        set(value) { field=value; if(!value)chimeAt.set(-1) }
    fun cue() { if (chimeEnabled) chimeAt.set(System.nanoTime()) }


    override fun create(sampleRate: Int, isStereo: Boolean, echoCanceler: Boolean, noiseSuppressor: Boolean): Boolean =
        sampleRate == StreamConfig.AUDIO_RATE && !isStereo

    @Synchronized override fun start(getMicrophoneData: GetMicrophoneData) {
        if (worker != null) return
        val samples = StreamConfig.AUDIO_RATE / 50
        val silence = ByteArray(samples * Short.SIZE_BYTES)
        worker = Executors.newSingleThreadScheduledExecutor { job ->
            Thread(job, "studio-silent-audio").apply { isDaemon = true }
        }.also {
            // A fixed delay deliberately avoids catch-up packet bursts after suspension.
            it.scheduleWithFixedDelay({
                val now=System.nanoTime()
                val start=chimeAt.get()
                val point=if(start < 0 || !chimeEnabled) -1L else (now-start)/1000*48/1000
                if(point >= 7680)chimeAt.compareAndSet(start,-1)
                val frameIndex=if(point in 0 until 7680L)point.toInt()else -1
                val pcm=if(frameIndex>=0) ByteArray(silence.size).also { out ->
                    for(i in 0 until samples) {
                        val value=Chime.sample(frameIndex+i).toInt()
                        out[2*i]=value.toByte()
                        out[2*i+1]=(value shr 8).toByte()
                    }
                } else silence
                getMicrophoneData.inputPCMData(Frame(pcm, 0, pcm.size, now / 1000))
            }, 0, 20, TimeUnit.MILLISECONDS)
        }
    }

    @Synchronized override fun stop() { worker?.shutdownNow(); worker = null; chimeAt.set(-1) }
    @Synchronized override fun isRunning() = worker != null
    override fun release() = stop()
}
