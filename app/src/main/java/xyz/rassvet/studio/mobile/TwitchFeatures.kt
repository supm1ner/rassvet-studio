package xyz.rassvet.studio.mobile

import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** No contact on construction. The operator must explicitly connect via the in-app dialog. */
internal class TwitchFeatures(private val show: (State) -> Unit, private val followed: (Follow) -> Unit) {
    internal data class State(
        val status: String = "Чат не подключён",
        val channel: String = "",
        val ready: Boolean = false,
        val lines: List<ChatLine> = emptyList(),
        val follows: List<Follow> = emptyList(),
        val followerStatus: String = "",
        val canReadOwnKey: Boolean = false,
    )
    private data class Login(val name: String, val id: String, val clientId: String, val scopes: Set<String>)
    private class Owner(val profile: Login, val token: String)
    private class Config(val name: String, val channel: String, val token: String, val includeFollowers: Boolean)
    private val ui = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder().callTimeout(8, TimeUnit.SECONDS)
        .connectTimeout(6, TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).build()
    private val ledger = FollowLedger()
    private val readThread = java.util.concurrent.Executors.newSingleThreadExecutor()
    @Volatile private var generation = 0
    private var socket: WebSocket? = null
    private var owner: Owner? = null
    private val activeCalls = mutableSetOf<okhttp3.Call>()
    private val lock = Any()
    private var state = State()
    private val loginPattern = Regex("[A-Za-z0-9_-]{10,80}")
    private val idPattern = Regex("[0-9]{1,25}")

    fun connect(name: String?, room: String, token: String, showFollowers: Boolean, clientId: String? = null, ownKey: Boolean = false) {
        disconnect()
        val g = generation
        publish(State(channel=room, status="Проверяем доступ Twitch…"))
        readThread.execute {
            val identity = validate(g, token)
            onMain(g) {
                if (identity == null || (name != null && identity.name != name) ||
                    (clientId != null && identity.clientId != clientId) ||
                    (clientId != null && !DeviceProtocol.scopes(showFollowers,ownKey).containsAll(identity.scopes)) ||
                    ("chat:read" !in identity.scopes && !showFollowers)) {
                    disconnect("Twitch не подтвердил логин или запрошенный доступ")
                    return@onMain
                }
                val args=Config(identity.name,room,token,showFollowers)
                if(ownKey && identity.name==room && DeviceProtocol.OWNER_KEY in identity.scopes) {
                    owner=Owner(identity,token)
                    publish(state.copy(canReadOwnKey=true))
                }
                if ("chat:read" in identity.scopes) connectSocket(g, args) else setStatus("Нет chat:read")
                if (args.includeFollowers) {
                    if ("moderator:read:followers" in identity.scopes) discoverChannel(g, identity, args)
                    else publish(state.copy(followerStatus="Нет права moderator:read:followers"))
                }
                revalidateLater(g, identity, args)
            }
        }
    }

    private fun connectSocket(g: Int, config: Config) {
        socket = client.newWebSocket(
            Request.Builder().url("wss://irc-ws.chat.twitch.tv:443").build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    if (generation != g) { webSocket.cancel(); return }
                    webSocket.send("PASS oauth:" + config.token + "\r\n")
                    webSocket.send("NICK " + config.name + "\r\n")
                    webSocket.send("CAP REQ :twitch.tv/tags twitch.tv/commands\r\n")
                }
                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (generation != g || text.length > 32_768) return
                    val lines = text.split("\r\n", "\n").take(96).filter { it.length in 1..900 }
                    for (line in lines) {
                        val ping = ChatProtocol.pong(line)
                        if (ping != null) { webSocket.send(ping); continue }
                        if (line.startsWith(":tmi.twitch.tv 001 ")) webSocket.send("JOIN #${config.channel}\r\n")
                    }
                    onMain(g) { receive(lines, config) }
                }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) =
                    onMain(g) { setStatus("Чат отключён", false) }
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null) }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
                    onMain(g) { setStatus("Не удалось подключить чат", false) }
            },
        )
    }

    private fun receive(lines: List<String>, config: Config) {
        var next = state
        val target = "#${config.channel}"
        for (line in lines) {
            val bare = if (line.startsWith('@')) line.substringAfter(' ') else line
            if (bare.startsWith(":tmi.twitch.tv 366 ${config.name} $target ") ||
                (bare.startsWith(":${config.name}!") && bare.endsWith(" JOIN $target"))) {
                next = next.copy(status="Чат подключён",ready=true)
            } else if (bare.startsWith(":tmi.twitch.tv NOTICE * :")) {
                next = next.copy(status="Twitch отклонил вход в чат",ready=false,lines=emptyList())
            } else if (bare.contains(" CLEARCHAT $target") && (bare.endsWith(" CLEARCHAT $target") || bare.contains(" CLEARCHAT $target :"))) {
                val user = bare.substringAfter(" CLEARCHAT $target", "").trim().removePrefix(":")
                next = next.copy(lines = if(user.isEmpty()) emptyList() else next.lines.filterNot { it.login == user })
            } else if (bare.contains(" CLEARMSG $target :")) {
                ChatProtocol.tag(line, "target-msg-id")?.let { id ->
                    next = next.copy(lines = next.lines.filterNot { it.id == id })
                }
            } else if (next.ready) {
                ChatProtocol.parse(line, config.channel)?.let { incoming ->
                    if (incoming.id == null || next.lines.none { it.id == incoming.id })
                        next = next.copy(lines=(next.lines + incoming).takeLast(20))
                }
            }
        }
        if (next != state) publish(next)
    }

    private fun discoverChannel(g: Int, login: Login, config: Config) {
        readThread.execute {
            val profile = request(g, "https://api.twitch.tv/helix/users?login=${config.channel}", config.token, login.clientId)
            val item = profile?.optJSONArray("data")?.optJSONObject(0)
            val id = item?.optString("id")?.takeIf { idPattern.matches(it) && item.optString("login") == config.channel }
            onMain(g) {
                if (id == null) publish(state.copy(followerStatus="Канал Twitch не подтверждён"))
                else followerPoll(g, login, config, id)
            }
        }
    }

    private fun followerPoll(g: Int, login: Login, config: Config, id: String) {
        readThread.execute {
            val response = request(g, "https://api.twitch.tv/helix/channels/followers?broadcaster_id=$id&first=5", config.token, login.clientId)
            val data = response?.optJSONArray("data")
            val available = data != null && !(data.length()==0 && (response?.optLong("total",0) ?: 0L)>0L)
            val now=System.currentTimeMillis()
            val recent = if (available) data?.let { rows ->
                (0 until minOf(rows.length(), 5)).mapNotNull { index ->
                    val row = rows.optJSONObject(index) ?: return@mapNotNull null
                    val userId = row.optString("user_id").takeIf { idPattern.matches(it) } ?: return@mapNotNull null
                    val name = ChatProtocol.login(row.optString("user_login")) ?: return@mapNotNull null
                    val time = FollowStamp.read(row.optString("followed_at"),now) ?: return@mapNotNull null
                    Follow(userId, name,time)
                }
            } else null
            onMain(g) {
                if (recent == null) {
                    ledger.reset()
                    publish(state.copy(follows=emptyList(),followerStatus="История подписок недоступна"))
                } else {
                    val firstNew = ledger.accept(recent,now)
                    publish(state.copy(follows=recent, followerStatus=if(recent.isEmpty()) "Новых подписок нет" else ""))
                    firstNew?.let(followed)
                    ui.postDelayed({ if (g == generation) followerPoll(g, login, config, id) }, 45_000)
                }
            }
        }
    }

    private fun revalidateLater(g: Int, login: Login, config: Config) {
        ui.postDelayed({
            if (g == generation) readThread.execute {
                val refreshed = validate(g, config.token)
                onMain(g) {
                    if (refreshed != login) disconnect("Доступ Twitch истёк. Подключите чат снова.")
                    else revalidateLater(g, login, config)
                }
            }
        }, 55L * 60L * 1000L)
    }

    private fun validate(g: Int, token: String): Login? {
        val result = request(g, "https://id.twitch.tv/oauth2/validate", token, null) ?: return null
        val name = ChatProtocol.login(result.optString("login")) ?: return null
        val cid = result.optString("client_id").takeIf { loginPattern.matches(it) } ?: return null
        if (result.optLong("expires_in", -1L) <= 0) return null
        val array = result.optJSONArray("scopes") ?: return null
        val id=result.optString("user_id").takeIf { idPattern.matches(it) } ?: return null
        return Login(name, id, cid, (0 until minOf(array.length(), 128)).map { array.optString(it) }.toSet())
    }

    private fun request(g: Int, url: String, token: String, clientId: String?): JSONObject? {
        if (g != generation) return null
        val authType = if (clientId == null) "OAuth" else "Bearer"
        return runCatching {
            val req = Request.Builder().url(url).header("Authorization", "$authType $token")
                .apply { if (clientId != null) header("Client-Id", clientId) }.build()
            val call=synchronized(lock) {
                if(g!=generation)return null
                client.newCall(req).also { activeCalls.add(it) }
            }
            try {
                call.execute().use { response ->
                    val flow = response.body?.source() ?: return@use null
                    if (!response.isSuccessful || flow.request(32769)) return@use null
                    JSONObject(flow.readUtf8())
                }
            } finally { synchronized(lock) { activeCalls.remove(call) } }
        }.getOrNull()
    }

    fun readOwnKey(done:(String?)->Unit) {
        val session=owner ?: return
        val g=generation
        readThread.execute {
            val p=session.profile
            val obj=request(g, "https://api.twitch.tv/helix/streams/key?broadcaster_id=${p.id}",session.token,p.clientId)
            val key=StreamConfig.key(obj?.optJSONArray("data")?.optJSONObject(0)?.optString("stream_key").orEmpty())
            onMain(g){done(key)}
        }
    }

    private fun onMain(g: Int, action: () -> Unit) { ui.post { if (g == generation) action() } }
    private fun setStatus(text: String, ready: Boolean = state.ready) =
        publish(state.copy(status=text,ready=ready,lines=if (ready) state.lines else emptyList()))
    private fun publish(s: State) { state = s; show(s) }

    fun disconnect(text: String = "Чат не подключён") {
        synchronized(lock) {
            generation++
            activeCalls.forEach { it.cancel() }
            activeCalls.clear()
        }
        ui.removeCallbacksAndMessages(null)
        socket?.cancel()
        socket = null
        owner = null
        client.dispatcher.cancelAll()
        ledger.reset()
        publish(State(status=text))
    }
    fun release() { disconnect(); readThread.shutdownNow(); client.connectionPool.evictAll() }
}
