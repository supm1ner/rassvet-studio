package xyz.rassvet.studio.mobile

import org.junit.Assert.*
import org.junit.Test

class DeviceProtocolTest {
    @Test fun onlyPublicActivationAndOptInScopes() {
        assertEquals("https://www.twitch.tv/activate", DeviceProtocol.ACTIVATE)
        assertEquals(listOf("chat:read"), DeviceProtocol.scopes(false,false))
        assertEquals(listOf("chat:read","moderator:read:followers","channel:read:stream_key"), DeviceProtocol.scopes(true,true))
        assertNull(DeviceProtocol.client("https://outside.invalid/?id=x"))
        assertNull(DeviceProtocol.display("AB12\nhttps://outside.invalid"))
        assertEquals("X5A-F19K",DeviceProtocol.display("X5A-F19K"))
    }
    @Test fun boundedPollingBackoffAndTerminalFailure() {
        assertEquals(5,DeviceProtocol.next(400,"authorization_pending",5))
        assertEquals(10,DeviceProtocol.next(400,"slow_down",5))
        assertEquals(60,DeviceProtocol.next(429,"slow_down",58))
        assertNull(DeviceProtocol.next(400,"access_denied",5))
        assertNull(DeviceProtocol.next(400,"expired_token",5))
        assertNull(DeviceProtocol.next(502,"error",5))
    }
}
