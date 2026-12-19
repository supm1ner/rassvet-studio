package xyz.rassvet.studio.mobile

internal data class Preset(val width: Int, val height: Int, val bitrate: Int, val title: String)

internal object StreamConfig {
    const val HOST = "ingest.global-contribute.live-video.net"
    private const val BASE = "rtmps://ingest.global-contribute.live-video.net:443/app/"
    private val keyPattern = Regex("""live_[A-Za-z0-9_-]{8,180}""")
    val presets = listOf(
        Preset(854, 480, 1_500_000, "480p · 1,5 Мбит/с"),
        Preset(1280, 720, 3_000_000, "720p · 3 Мбит/с"),
    )
    const val FPS = 30
    const val KEYFRAME_SECONDS = 2
    const val AUDIO_RATE = 48_000
    const val AUDIO_BITRATE = 96_000

    fun key(raw: CharSequence): String? =
        raw.trim().toString().takeIf { keyPattern.matches(it) }

    fun endpoint(key: String): String? =
        key.takeIf { keyPattern.matches(it) }?.let { BASE + it }
}
