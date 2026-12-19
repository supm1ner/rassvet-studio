package xyz.rassvet.studio.mobile

import org.junit.Assert.*
import org.junit.Test
import java.net.URI

class StreamConfigTest {
    @Test fun endpointIsAlwaysFixedAndSecure() {
        for (sample in listOf("live_example_123ABC", "live_sub_fixture-AbC_000")) {
            val url = URI(StreamConfig.endpoint(sample)!!)
            assertEquals("rtmps", url.scheme)
            assertEquals(StreamConfig.HOST, url.host)
            assertEquals(443, url.port)
            assertEquals("/app/" + sample, url.path)
            assertNull(url.rawQuery)
            assertNull(url.userInfo)
        }
    }
    @Test fun invalidCredentialsNeverCreateAnEndpoint() {
        for (sample in listOf("", "live_x", "rtmps://outside.invalid/app/live_sample123", "live_sample123?flag", "live_sample123#x", "live_sample123\nmore", "live_sample123/../other", "live_★sample123", "live_" + "a".repeat(181))) {
            assertNull(StreamConfig.key(sample))
            assertNull(StreamConfig.endpoint(sample))
        }
    }
    @Test fun trimOnlyOuterPasteWhitespace() {
        assertEquals("live_sample123", StreamConfig.key("  live_sample123\n "))
        assertNull(StreamConfig.key("live_sample 123"))
    }
}
