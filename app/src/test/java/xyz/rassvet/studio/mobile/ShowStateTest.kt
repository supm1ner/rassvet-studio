package xyz.rassvet.studio.mobile

import org.junit.Assert.*
import org.junit.Test
import kotlin.math.abs

class ShowStateTest {
    @Test fun licensedChatIsPlainTextChannelBoundAndSpaceSafe() {
        assertNull(ChatProtocol.login("hello\r\nJOIN #elsewhere"))
        assertNull(ChatProtocol.token("live_this_is_not_an_oauth_access_token\r\n"))
        assertEquals("studio_channel", ChatProtocol.login(" Studio_Channel "))
        val good = "@id=one :sample_user!sample@host PRIVMSG #studio_channel :Привет! <b>текст</b>"
        assertEquals(ChatLine("sample_user", "Привет! <b>текст</b>", "one"), ChatProtocol.parse(good, "studio_channel"))
        assertNull(ChatProtocol.parse(good, "other"))
        assertNull(ChatProtocol.parse(":system NOTICE * :not a chat message", "studio_channel"))
        assertEquals("PONG :tmi.twitch.tv\r\n",ChatProtocol.pong("PING :tmi.twitch.tv"))
        assertNull(ChatProtocol.pong("PING :hi\r\nJOIN #other"))
    }
    @Test fun baselineIsSilentAndNewFollowerIsDeduplicated() {
        val a=Follow("12","a",110); val b=Follow("13","b",120); val c=Follow("14","c",130)
        val ledger=FollowLedger()
        assertNull(ledger.accept(listOf(b,a),125))
        assertNull(ledger.accept(listOf(b,a),126))
        assertEquals(c,ledger.accept(listOf(c,b,a),131))
        assertNull(ledger.accept(listOf(c,b,a),132))
        ledger.reset()
        assertNull(ledger.accept(listOf(c,b,a),133))
    }
    @Test fun oldFollowerReenteringLatestFiveIsNotNewEvenIfRecent() {
        val ledger=FollowLedger()
        fun entry(n:Int,time:Long) = Follow(n.toString(),"viewer"+n,time)
        val now=1_800_000_000_000L
        val old=entry(6,now-7_000)
        val first=(1..5).map { entry(it,now-it*1000) }
        assertNull(ledger.accept(first,now))
        assertNull(ledger.accept(first.drop(1)+old,now+1000))
        assertNull(ledger.accept(listOf(entry(7, now-1000))+first.take(4), now+2000))
        val fresh=entry(8,now+3000)
        assertSame(fresh,ledger.accept(listOf(fresh)+first.take(4),now+4000))
        val tooOld=entry(9,now+4500)
        assertNull(ledger.accept(listOf(tooOld, fresh), now+500_000))
    }
    @Test fun authoritativeTimestampIsBoundedAndMustBePreciseUtc() {
        val now=java.time.Instant.parse("2026-03-16T13:00:00Z").toEpochMilli()
        assertEquals(now,FollowStamp.read("2026-03-16T13:00:00.000Z",now))
        assertNull(FollowStamp.read("2026-03-16T14:00:00Z",now))
        assertNull(FollowStamp.read("foo",now))
        assertNull(FollowStamp.read("2026-03-16T13:00:00+00:00",now))
    }
    @Test fun reminderStartsAtConfirmedLiveMinuteFiveAndDoesNotBurstAfterPause() {
        val clock=BroadcastClock()
        assertFalse(clock.tick(800_000))
        clock.start(100)
        assertFalse(clock.tick(300_099))
        assertTrue(clock.tick(300_100))
        assertTrue(clock.visible(306_099))
        assertFalse(clock.visible(306_100))
        assertFalse(clock.tick(307_000))
        assertTrue(clock.tick(4_000_000))
        assertFalse(clock.tick(4_000_001))
        clock.stop()
        assertFalse(clock.tick(Long.MAX_VALUE))
    }
    @Test fun originalAlertToneStaysQuietAndReturnsToSilence() {
        assertEquals(0,Chime.sample(-1).toInt())
        assertEquals(0,Chime.sample(7680).toInt())
        val max=(0..7679).maxOf { abs(Chime.sample(it).toInt()) }
        assertTrue(max in 900..1500)
    }
}
