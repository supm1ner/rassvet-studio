package xyz.rassvet.studio.mobile

import java.util.Locale
import kotlin.math.PI
import kotlin.math.sin

internal enum class Scene(val label: String) {
    CAMERA("Камера"), START("Скоро начнём"), BREAK("Перерыв")
}

internal data class ChatLine(val login: String, val text: String, val id: String?)
internal data class Follow(val id: String, val name: String, val followedAt: Long)
internal data class CenterAlert(val title: String, val detail: String, val from: Long, val until: Long)

internal object ChatProtocol {
    private val loginPattern = Regex("[a-z0-9_]{3,25}")
    private val tokenPattern = Regex("[A-Za-z0-9_-]{20,128}")
    private val rawLine = Regex("""^:([A-Za-z0-9_]{3,25})![^ ]{1,160} PRIVMSG #([a-z0-9_]{3,25}) :(.{1,500})$""")
    fun login(input: CharSequence): String? =
        input.trim().toString().lowercase(Locale.ROOT).takeIf { loginPattern.matches(it) }
    fun token(input: CharSequence): String? =
        input.trim().toString().removePrefix("oauth:").takeIf { tokenPattern.matches(it) && !it.startsWith("live_") }
    fun clean(value: String, limit: Int): String =
        value.filterNot { it.isISOControl() || Character.getType(it) == Character.FORMAT.toInt() }.trim().take(limit)
    fun parse(line: String, channel: String): ChatLine? {
        val tags = if (line.startsWith("@")) line.substringBefore(' ').drop(1) else ""
        val body = if (tags.isNotEmpty()) line.substringAfter(' ') else line
        val match = rawLine.matchEntire(body) ?: return null
        if (match.groupValues[2] != channel) return null
        val text = clean(match.groupValues[3], 130)
        if (text.isBlank()) return null
        val id = tag(line, "id")?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{1,60}")) }
        return ChatLine(match.groupValues[1], text, id)
    }
    fun tag(line: String, key: String): String? {
        if (!line.startsWith("@")) return null
        return line.substringBefore(' ').drop(1).split(';').firstOrNull { it.startsWith("$key=") }?.substringAfter('=')
    }
    fun pong(line: String): String? {
        if (!line.startsWith("PING :")) return null
        val name = line.drop(6).takeIf { it.matches(Regex("[A-Za-z0-9._-]{1,80}")) } ?: return null
        return "PONG :$name\r\n"
    }
}

internal object FollowStamp {
    private val date = Regex("""[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z""")
    fun read(text: String, now: Long): Long? {
        if(!date.matches(text))return null
        return runCatching { java.time.Instant.parse(text).toEpochMilli() }.getOrNull()
            ?.takeIf { it in 1_000_000_000_000L..now+30_000L }
    }
}

internal class FollowLedger {
    private var watermark: Long? = null
    private val seen = LinkedHashSet<String>()
    fun reset() { watermark = null; seen.clear() }
    fun accept(rows: List<Follow>, now: Long): Follow? {
        val latest = rows.take(5).distinctBy { it.id }.filter { it.followedAt <= now+30_000L }
        val mark = watermark
        // New names in a bounded window can be older followers re-entering after
        // somebody unfollows. Only an authoritative timestamp beyond our high
        // watermark, not a change to top-five membership, can trigger a toast.
        val fresh = if (mark == null) null else latest.filter {
            it.id !in seen && it.followedAt > mark && it.followedAt >= now-300_000L
        }.maxByOrNull { it.followedAt }
        watermark=maxOf(mark ?: Long.MIN_VALUE,latest.maxOfOrNull { it.followedAt } ?: now)
        for (f in latest) seen.add(f.id)
        while (seen.size > 64) seen.remove(seen.first())
        return fresh
    }
}

internal class BroadcastClock {
    private var due: Long? = null
    private var end: Long = 0
    fun start(now: Long) { due = now + 300_000; end = 0 }
    fun stop() { due = null; end = 0 }
    /** Returns true at most once per 300 seconds, even after a stalled device resumes. */
    fun tick(now: Long): Boolean {
        val next = due ?: return false
        if (now < next) return false
        due = now + 300_000
        end = now + 6_000
        return true
    }
    fun visible(now: Long) = due != null && now < end
}

internal object Chime {
    private const val RATE = 48_000
    private const val LENGTH = RATE * 16 / 100
    fun sample(n: Int): Short {
        if (n !in 0 until LENGTH) return 0
        val local = n % (LENGTH / 2)
        val attack = (local / (RATE * .018)).coerceAtMost(1.0)
        val release = (((LENGTH / 2) - local) / (RATE * .049)).coerceAtMost(1.0)
        val f = if (n < LENGTH / 2) 660.0 else 880.0
        return (sin(2 * PI * f * local / RATE) * attack * release * 1450).toInt().toShort()
    }
}
