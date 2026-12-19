package xyz.rassvet.studio.mobile

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.InputFilter
import android.text.InputType
import android.view.Gravity
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.pedro.common.AudioCodec
import com.pedro.common.ConnectChecker
import com.pedro.common.VideoCodec
import com.pedro.common.socket.base.SocketType
import com.pedro.encoder.input.sources.video.Camera2Source
import com.pedro.encoder.input.video.CameraHelper
import com.pedro.library.rtmp.RtmpStream
import java.util.Locale

class MainActivity : Activity() {
    private enum class State { IDLE, PREVIEW, CONNECTING, LIVE }

    private val canvas = Color.rgb(16, 18, 20)
    private val panel = Color.rgb(25, 28, 32)
    private val edge = Color.rgb(60, 66, 75)
    private val ink = Color.rgb(248, 242, 240)
    private val soft = Color.rgb(175, 181, 190)
    private val red = Color.rgb(192, 52, 67)
    private val rose = Color.rgb(255, 154, 161)
    private val gold = Color.rgb(216, 172, 81)

    private lateinit var root: LinearLayout
    private lateinit var screen: SurfaceView
    private lateinit var placeholder: TextView
    private lateinit var status: TextView
    private lateinit var details: TextView
    private lateinit var keyBox: EditText
    private lateinit var previewButton: Button
    private lateinit var flipButton: Button
    private lateinit var liveButton: Button
    private lateinit var qualityButton: Button
    private var state = State.IDLE
    private var active = false
    private var selected = 1
    private var generation = 0
    private var liveAt = 0L
    private var lastMetric = 0L
    private var front = false
    private var engine: RtmpStream? = null
    private var camera: Camera2Source? = null
    private var dialog: AlertDialog? = null
    private lateinit var chatInfo: TextView
    private lateinit var ownKeyButton: Button
    private lateinit var sceneButtons: Map<Scene, Button>
    private var scene = Scene.CAMERA
    private var chatSnapshot = TwitchFeatures.State()
    private var showChatOnAir = true
    private var showFollowersOnAir = false
    private var sounds = false
    private var feed: SilentFeed? = null
    private val render = Handler(Looper.getMainLooper())
    private val clock = BroadcastClock()
    private var alert: CenterAlert? = null
    private var lastVisual: List<Any?>? = null
    private var redrawQueued = false
    private var lastVisualAt = 0L
    private val twitch by lazy {
        TwitchFeatures(::updateTwitch) { follower ->
            if (state == State.LIVE && showFollowersOnAir) center("Новая подписка", "@"+follower.name, priority=true)
        }
    }

    private var publicCode: String? = null
    private val deviceGrant by lazy {
        PublicDeviceGrant(
            { code -> publicCode=code; deviceCodeDialog(code) },
            { status -> publicCode=null; if(active)details.text=status },
            { client, room, access, follows, ownKey ->
                publicCode=null
                showFollowersOnAir=follows
                showChatOnAir=true
                dialog?.dismiss();dialog=null
                twitch.connect(null,room,access,follows,client,ownKey)
            },
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        createInterface()
        refresh()
    }

    override fun onResume() {
        super.onResume()
        active = true
        deviceGrant.resume()
    }

    override fun onPause() {
        active = false
        deviceGrant.pause()
        super.onPause()
    }

    override fun onStop() {
        // There is no background camera service or automatic reconnect.
        dialog?.dismiss(); dialog = null
        stopAll("Трансляция и камера выключены")
        twitch.disconnect()
        keyBox.text.clear()
        super.onStop()
    }

    override fun onDestroy() {
        stopAll()
        twitch.release()
        deviceGrant.cancel()
        super.onDestroy()
    }

    private fun createInterface() {
        root = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(canvas)
            setPadding(dp(18), dp(12), dp(18), dp(12))
        }
        root.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                view.setPadding(bars.left + dp(18), bars.top + dp(12), bars.right + dp(18), bars.bottom + dp(12))
            }
            insets
        }
        val left = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(left, LinearLayout.LayoutParams(0, -1, 1.52f).apply { marginEnd = dp(15) })

        val meta = text("ЛИЦЕЙ 34 СТУДИЯ   /   КОСТРОМА", 12f, gold, true)
        meta.letterSpacing = .13f
        left.addView(meta)
        left.addView(text("Камера", 27f, ink, true).apply { setPadding(0, dp(3), 0, dp(8)) })

        val display = FrameLayout(this).apply { setBackgroundColor(Color.rgb(8, 10, 12)) }
        screen = SurfaceView(this).apply {
            setSecure(true)
            contentDescription = "Локальный предпросмотр камеры"
            holder.addCallback(object : SurfaceHolder.Callback {
                override fun surfaceCreated(holder: SurfaceHolder) {}
                override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                    if (state != State.IDLE) engine?.getGlInterface()?.setPreviewResolution(width, height)
                }
                override fun surfaceDestroyed(holder: SurfaceHolder) {
                    if (state != State.IDLE) stopAll("Камера выключена")
                }
            })
        }
        display.addView(screen, FrameLayout.LayoutParams(-1, -1))
        placeholder = text("Предпросмотр выключен\nКамера не используется", 14f, soft).apply {
            gravity = Gravity.CENTER
            setBackgroundColor(Color.rgb(10, 12, 14))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        display.addView(placeholder, FrameLayout.LayoutParams(-1, -1))
        left.addView(display, LinearLayout.LayoutParams(-1, 0, 1f))
        val scenes = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        sceneButtons = Scene.entries.associateWith { mode ->
            button(mode.label, false) {
                scene = mode
                refresh()
                redraw()
            }.also { view ->
                scenes.addView(view, LinearLayout.LayoutParams(0, dp(45), 1f).apply {
                    if (mode != Scene.BREAK) marginEnd = dp(6)
                })
            }
        }
        left.addView(scenes, LinearLayout.LayoutParams(-1, dp(45)).apply { topMargin = dp(7) })
        val footer = text("ТОЛЬКО КАМЕРА  ·  БЕЗ МИКРОФОНА  ·  RTMPS", 10f, soft, true)
        footer.letterSpacing = .09f
        footer.setPadding(0, dp(9), 0, 0)
        left.addView(footer)

        val scroll = ScrollView(this).apply {
            isFillViewport = true
            clipToPadding = false
            background = shape(panel, dp(15), edge)
        }
        root.addView(scroll, LinearLayout.LayoutParams(0, -1, 1f))
        val controls = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        scroll.addView(controls, FrameLayout.LayoutParams(-1, -2))

        val header = text("ПРЯМОЙ ЭФИР TWITCH", 12f, rose, true).apply { letterSpacing = .12f }
        controls.addView(header)
        status = text("Не в эфире", 21f, ink, true).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            setPadding(0, dp(5), 0, dp(3))
        }
        controls.addView(status)
        details = text("", 12f, soft).apply { setPadding(0, dp(2), 0, dp(8)) }
        controls.addView(details)

        val qualityRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        qualityButton = button("", false) { chooseQuality() }
        qualityButton.contentDescription = "Выбрать качество"
        qualityRow.addView(qualityButton, LinearLayout.LayoutParams(0, dp(48), 1f).apply { marginEnd = dp(7) })
        flipButton = button("Сменить", false) { flipCamera() }
        flipButton.contentDescription = "Сменить камеру"
        qualityRow.addView(flipButton, LinearLayout.LayoutParams(0, dp(48), .67f))
        controls.addView(qualityRow)

        val keyLabel = text("КЛЮЧ ЭФИРА", 10f, soft, true).apply {
            letterSpacing = .11f
            setPadding(0, dp(9), 0, dp(3))
        }
        controls.addView(keyLabel)
        keyBox = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setTextColor(ink)
            setHintTextColor(soft)
            hint = "Вставьте ключ Twitch"
            textSize = 13f
            setSingleLine(true)
            setPadding(dp(9), 0, dp(9), 0)
            background = shape(canvas, dp(8), edge)
            filters = arrayOf(InputFilter.LengthFilter(190))
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            imeOptions = android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or android.view.inputmethod.EditorInfo.IME_ACTION_DONE
        }
        controls.addView(keyBox, LinearLayout.LayoutParams(-1, dp(48)))

        previewButton = button("Включить предпросмотр", false) { onPreviewClick() }
        controls.addView(previewButton, LinearLayout.LayoutParams(-1, dp(48)).apply { topMargin = dp(7) })
        liveButton = button("Выйти в эфир", true) { onLiveClick() }
        controls.addView(liveButton, LinearLayout.LayoutParams(-1, dp(48)).apply { topMargin = dp(5) })
        val extras = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        extras.addView(button("Чат Twitch", false) { openTwitch() }, LinearLayout.LayoutParams(0, dp(45), 1f).apply { marginEnd = dp(7) })
        extras.addView(button("Оповещения", false) { alertSettings() }, LinearLayout.LayoutParams(0, dp(45), 1f))
        controls.addView(extras, LinearLayout.LayoutParams(-1, dp(45)).apply { topMargin = dp(7) })
        chatInfo = text("", 12f, soft).apply {
            isSaveEnabled=false
            setPadding(0,dp(8),0,0)
        }
        controls.addView(chatInfo)
        ownKeyButton=button("Получить ключ своего канала",false){ obtainOwnKey() }.apply { visibility=View.GONE }
        controls.addView(ownKeyButton,LinearLayout.LayoutParams(-1,dp(45)))
        controls.addView(text("При сворачивании приложения или блокировке телефона эфир прекращается.", 11f, soft)
            .apply { setPadding(0, dp(7), 0, 0) })

        root.isFocusableInTouchMode = true
        setContentView(root)
        root.requestFocus()
    }

    private fun chooseQuality() {
        if (state != State.IDLE) return
        val names = StreamConfig.presets.map { it.title }.toTypedArray()
        dialog = AlertDialog.Builder(this).setTitle("Качество эфира")
            .setSingleChoiceItems(names, selected) { dlg, which ->
                selected = which
                dlg.dismiss()
                refresh()
            }.setNegativeButton("Отмена", null).show()
    }

    private fun onPreviewClick() {
        if (!active) return
        if (state == State.PREVIEW) {
            stopAll("Камера выключена")
            return
        }
        if (state != State.IDLE) return
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.CAMERA), 21)
            return
        }
        openPreview()
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (code != 21) return
        if (results.firstOrNull() != PackageManager.PERMISSION_GRANTED) {
            status.text = "Доступ к камере не выдан"
            details.text = "Разрешите камеру в настройках Android и включите предпросмотр снова."
            return
        }
        if (active) openPreview()
        else details.text = "Доступ выдан. Нажмите «Включить предпросмотр»."
    }

    private fun openPreview() {
        if (!active || !screen.holder.surface.isValid || state != State.IDLE) return
        val id = ++generation
        val preset = StreamConfig.presets[selected]
        try {
            val source = Camera2Source(this)
            val pcm = SilentFeed().also { it.chimeEnabled = sounds }
            feed = pcm
            val stream = RtmpStream(this, callbacks(id), source, pcm)
            engine = stream
            camera = source
            front = false
            stream.getStreamClient().apply {
                setSocketType(SocketType.JAVA)
                setTlsHostVerification(true)
                setSocketTimeout(5000L)
                setReTries(0)
                setLogs(false)
                shouldFailOnRead(true)
            }
            stream.setVideoCodec(VideoCodec.H264)
            stream.setAudioCodec(AudioCodec.AAC)
            if (!stream.prepareVideo(preset.width, preset.height, preset.bitrate, StreamConfig.FPS, StreamConfig.KEYFRAME_SECONDS, 0) ||
                !stream.prepareAudio(StreamConfig.AUDIO_RATE, false, StreamConfig.AUDIO_BITRATE)) {
                stopAll("Этот режим камеры не поддерживается")
                details.text = "Выберите другое разрешение и проверьте, не занята ли камера."
                return
            }
            stream.startPreview(screen.holder.surface, screen.width, screen.height)
            state = State.PREVIEW
            lastVisual=null
            refresh()
            redraw()
        } catch (_: Exception) {
            stopAll("Не удалось открыть камеру")
            details.text = "Закройте другие приложения с камерой или попробуйте другой режим."
        }
    }

    private fun flipCamera() {
        if (state != State.PREVIEW) return
        val source = camera ?: return
        val next = if (front) CameraHelper.Facing.BACK else CameraHelper.Facing.FRONT
        if (source.getCameraResolutions(next).isEmpty()) {
            details.text = "На этом телефоне вторая камера недоступна."
            return
        }
        runCatching { source.switchCamera() }.onSuccess {
            front = source.getCameraFacing() == CameraHelper.Facing.FRONT
            refresh()
        }.onFailure { details.text = "Не удалось переключить камеру." }
    }

    private fun onLiveClick() {
        if (state == State.CONNECTING || state == State.LIVE) {
            stopAll("Эфир завершён")
            return
        }
        if (!active || state != State.PREVIEW || dialog?.isShowing == true) return
        if (StreamConfig.key(keyBox.text) == null) {
            keyBox.error = "Нужен действующий ключ Twitch, не ссылка"
            keyBox.requestFocus()
            return
        }
        dialog = AlertDialog.Builder(this)
            .setTitle("Начать публичный эфир?")
            .setMessage("Twitch получит изображение с этой камеры. Микрофон не используется. При уходе из приложения эфир завершится.")
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Выйти в эфир") { _, _ -> beginBroadcast() }
            .show()
    }

    private fun beginBroadcast() {
        if (!active || state != State.PREVIEW || !screen.holder.surface.isValid) return
        val stream = engine ?: return
        val endpoint = StreamConfig.key(keyBox.text)?.let(StreamConfig::endpoint) ?: return
        keyBox.text.clear()
        (getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)
            ?.hideSoftInputFromWindow(keyBox.windowToken, 0)
        root.requestFocus()
        state = State.CONNECTING
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        refresh()
        try {
            stream.startStream(endpoint)
        } catch (_: Exception) {
            stopAll("Не удалось запустить эфир")
        }
    }

    private fun callbacks(id: Int) = object : ConnectChecker {
        override fun onConnectionStarted(url: String) = Unit
        override fun onConnectionSuccess() = ui(id) {
            if (state == State.CONNECTING) {
                liveAt = SystemClock.elapsedRealtime()
                lastMetric = 0L
                state = State.LIVE
                clock.start(liveAt)
                render.removeCallbacks(liveTicker)
                render.post(liveTicker)
                refresh()
            }
        }
        override fun onConnectionFailed(reason: String) = ui(id) {
            stopAll("Twitch не подтвердил подключение")
            details.text = "Проверьте сеть и ключ эфира. Повторного запуска не будет без подтверждения."
        }
        override fun onDisconnect() = ui(id) { stopAll("Twitch отключился") }
        override fun onAuthError() = ui(id) {
            stopAll("Ключ эфира отклонён")
            details.text = "Проверьте актуальный ключ в панели Twitch."
        }
        override fun onAuthSuccess() = Unit
        override fun onNewBitrate(bitrate: Long) = ui(id) {
            if (state == State.LIVE && SystemClock.elapsedRealtime() - lastMetric > 750) {
                lastMetric = SystemClock.elapsedRealtime()
                val seconds = ((lastMetric - liveAt) / 1000).coerceAtLeast(0)
                details.text = String.format(Locale.ROOT, "%02d:%02d  ·  %d кбит/с  ·  без микрофона", seconds / 60, seconds % 60, bitrate / 1000)
            }
        }
    }

    private fun ui(id: Int, block: () -> Unit) {
        runOnUiThread { if (id == generation && engine != null && !isDestroyed) block() }
    }

    private fun stopAll(note: String? = null) {
        ++generation
        val previous = engine
        engine = null
        camera = null
        feed = null
        alert = null
        clock.stop()
        render.removeCallbacksAndMessages(null)
        redrawQueued = false
        lastVisual = null
        state = State.IDLE
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        runCatching { previous?.release() }
        if (::status.isInitialized) {
            refresh()
            if (note != null) status.text = note
        }
    }

    private fun refresh() {
        placeholder.visibility = if (state == State.IDLE) View.VISIBLE else View.GONE
        status.text = when (state) {
            State.IDLE -> "Не в эфире"
            State.PREVIEW -> "Локальный предпросмотр"
            State.CONNECTING -> "Подключаемся…"
            State.LIVE -> "В ЭФИРЕ"
        }
        status.setTextColor(if (state == State.LIVE) rose else ink)
        details.text = when (state) {
            State.IDLE -> "Камера выключена. Нажмите «Включить предпросмотр»."
            State.PREVIEW -> if (front) "Фронтальная камера · видео не отправляется" else "Основная камера · видео не отправляется"
            State.CONNECTING -> "Ожидаем подтверждение от Twitch."
            State.LIVE -> "Камера передаёт видео на Twitch."
        }
        qualityButton.text = StreamConfig.presets[selected].title
        qualityButton.isEnabled = state == State.IDLE
        flipButton.isEnabled = state == State.PREVIEW
        keyBox.isEnabled = state == State.IDLE || state == State.PREVIEW
        previewButton.isEnabled = state == State.IDLE || state == State.PREVIEW
        previewButton.text = if (state == State.PREVIEW) "Выключить предпросмотр" else "Включить предпросмотр"
        liveButton.text = if (state == State.CONNECTING || state == State.LIVE) "Завершить эфир" else "Выйти в эфир"
        liveButton.isEnabled = state != State.IDLE
        sceneButtons.forEach { (mode,view) ->
            view.text = if (scene == mode) "● " + mode.label else mode.label
            view.isSelected = scene == mode
        }
        updateChatInfo()
    }

    private fun openTwitch() {
        if (!active || dialog?.isShowing == true) return
        if (chatSnapshot.ready || chatSnapshot.follows.isNotEmpty()) {
            val current = if(showChatOnAir) "Чат отображается в видео." else "Чат скрыт в видео."
            val panel = AlertDialog.Builder(this).setTitle("Twitch · #"+chatSnapshot.channel)
                .setMessage(current + "\nПоследние сообщения доступны в панели.")
                .setPositiveButton(if(showChatOnAir) "Скрыть чат" else "Показывать чат") { _,_ ->
                    showChatOnAir=!showChatOnAir; redraw(); updateChatInfo()
                }.setNegativeButton("Отключить Twitch") { _,_ -> twitch.disconnect() }
            if(chatSnapshot.follows.isNotEmpty())panel.setNeutralButton(
                if(showFollowersOnAir)"Скрыть подписки" else "Показывать подписки",
            ) { _,_ ->
                showFollowersOnAir=!showFollowersOnAir
                if(!showFollowersOnAir && alert?.title=="Новая подписка")alert=null
                redraw();updateChatInfo()
            }
            dialog=panel.show()
            return
        }
        if(state==State.LIVE || state==State.CONNECTING) {
            AlertDialog.Builder(this).setTitle("Twitch во время эфира")
                .setMessage("Открытие браузера завершит текущий эфир. Для входа в браузере остановите эфир. Если уже есть токен, возможно ручное подключение в этой панели.")
                .setPositiveButton("Ручной вход"){_,_->openManualTwitch()}.setNegativeButton("Отмена",null).show()
            return
        }
        if(deviceGrant.isPending && publicCode!=null) {
            deviceCodeDialog(publicCode!!)
            return
        }
        AlertDialog.Builder(this).setTitle("Подключить Twitch")
            .setMessage("Обычный вход откроет официальный Twitch в браузере. Вручную вставлять токен не нужно.")
            .setPositiveButton("Войти в браузере"){_,_->deviceSetup()}
            .setNeutralButton("Ручной вход"){_,_->openManualTwitch()}.setNegativeButton("Отмена",null).show()
    }

    private fun deviceSetup() {
        val fields=LinearLayout(this).apply { orientation=LinearLayout.VERTICAL; setPadding(dp(18),0,dp(18),0) }
        fun field(title:String):EditText=EditText(this).apply {
            hint=title;setSingleLine(true);isSaveEnabled=false;importantForAutofill=View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            fields.addView(this,LinearLayout.LayoutParams(-1,dp(48)))
        }
        val client=field("Public Client ID приложения Twitch")
        val room=field("Канал Twitch").apply { setText("lyceum34_kostroma") }
        val follows=CheckBox(this).apply {text="Показывать последние подписки в кадре";fields.addView(this)}
        val owner=CheckBox(this).apply {text="Разрешить заполнить ключ своего канала";fields.addView(this)}
        fields.addView(text("Client ID — открытый идентификатор Public приложения, не Client Secret. Чат после входа виден в кадре, его можно скрыть.",12f,soft))
        val form=AlertDialog.Builder(this).setTitle("Вход в Twitch")
            .setView(ScrollView(this).apply {addView(fields)})
            .setNegativeButton("Отмена",null).setPositiveButton("Получить код",null).create()
        dialog=form
        form.setOnShowListener {
            form.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val id=DeviceProtocol.client(client.text) ?: return@setOnClickListener run {client.error="Нужен Public Client ID"}
                val channel=ChatProtocol.login(room.text) ?: return@setOnClickListener run {room.error="Введите название канала"}
                val wantFollowers=follows.isChecked
                val wantOwner=owner.isChecked
                form.dismiss()
                details.text="Запрашиваем код Twitch…"
                deviceGrant.start(id,channel,wantFollowers,wantOwner)
            }
        }
        form.show()
    }

    private fun deviceCodeDialog(code:String) {
        if(!active)return
        dialog?.dismiss()
        dialog=AlertDialog.Builder(this).setTitle("Введите код: $code")
            .setMessage("Откройте twitch.tv/activate, введите код и подтвердите доступ. Затем вернитесь в Лицей 34 Студия.")
            .setPositiveButton("Открыть Twitch"){_,_->
                runCatching { startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(DeviceProtocol.ACTIVATE))) }
                    .onFailure { details.text="Откройте twitch.tv/activate самостоятельно." }
            }
            .setNegativeButton("Отменить вход"){_,_->deviceGrant.cancel();publicCode=null}
            .show()
    }

    private fun obtainOwnKey() {
        if(!chatSnapshot.canReadOwnKey || state==State.LIVE || state==State.CONNECTING)return
        dialog=AlertDialog.Builder(this).setTitle("Заполнить ключ своего канала?")
            .setMessage("Получим ключ только вашего канала Twitch и поместим его в скрытое поле. Эфир не начнётся автоматически.")
            .setPositiveButton("Получить ключ"){_,_->
                twitch.readOwnKey{key->
                    if(active && (state==State.IDLE || state==State.PREVIEW)) {
                        if(key==null)details.text="Twitch не выдал ключ канала."
                        else {keyBox.setText(key);details.text="Ключ вставлен. Запуск эфира требует подтверждения."}
                    }
                }
            }.setNegativeButton("Отмена",null).show()
    }

    private fun openManualTwitch() {
        val fields=LinearLayout(this).apply { orientation=LinearLayout.VERTICAL; setPadding(dp(18),0,dp(18),0) }
        fun field(hintLabel: String, secret: Boolean = false): EditText = EditText(this).apply {
            hint=hintLabel
            setSingleLine(true)
            isSaveEnabled=false
            importantForAutofill=View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            imeOptions=android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            inputType=InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or
                if(secret) InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_TEXT_VARIATION_NORMAL
            filters=arrayOf(InputFilter.LengthFilter(if(secret) 140 else 28))
            fields.addView(this,LinearLayout.LayoutParams(-1,dp(48)))
        }
        val room=field("Канал Twitch").apply { setText("lyceum34_kostroma") }
        val name=field("Логин Twitch владельца токена")
        val token=field("OAuth-токен Twitch, не ключ эфира",true)
        val follows=CheckBox(this).apply {
            text="Показывать последние подписки в кадре"
            fields.addView(this)
        }
        val hint=text("Чат после подключения виден в кадре, его можно скрыть. Для чата нужен доступ chat:read; имена подписчиков появятся только с отдельным доступом moderator:read:followers владельца канала или модератора.",12f,soft)
        fields.addView(hint)
        val sheet=AlertDialog.Builder(this).setTitle("Подключить Twitch")
            .setView(ScrollView(this).apply { addView(fields) })
            .setNegativeButton("Отмена",null).setPositiveButton("Подключить",null).create()
        dialog=sheet
        sheet.setOnDismissListener { token.text.clear() }
        sheet.setOnShowListener {
            sheet.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val channel=ChatProtocol.login(room.text) ?: return@setOnClickListener run { room.error="Введите только название канала" }
                val login=ChatProtocol.login(name.text) ?: return@setOnClickListener run { name.error="Введите логин Twitch" }
                val access=ChatProtocol.token(token.text) ?: return@setOnClickListener run { token.error="Нужен Twitch OAuth-токен" }
                val showFollows=follows.isChecked
                showChatOnAir=true
                showFollowersOnAir=showFollows
                token.text.clear()
                sheet.dismiss()
                twitch.connect(login,channel,access,showFollows)
            }
        }
        sheet.show()
    }

    private fun alertSettings() {
        if(dialog?.isShowing == true)return
        dialog=AlertDialog.Builder(this).setTitle("Оповещения в видео")
            .setMessage("Напоминание о подписке появляется в кадре каждые пять минут активного эфира. Ничего не отправляется в чат. По умолчанию оповещения тихие.")
            .setPositiveButton(if(sounds) "Выключить звук" else "Включить тихий звук") { _,_ ->
                sounds=!sounds;feed?.chimeEnabled=sounds
            }.setNegativeButton("Закрыть",null).show()
    }

    private fun updateTwitch(next: TwitchFeatures.State) {
        chatSnapshot=next
        if(::chatInfo.isInitialized)updateChatInfo()
        redraw()
    }

    private fun updateChatInfo() {
        if(!::chatInfo.isInitialized)return
        val ch=chatSnapshot
        if(::ownKeyButton.isInitialized) {
            ownKeyButton.visibility=if(ch.canReadOwnKey)View.VISIBLE else View.GONE
            ownKeyButton.isEnabled=state==State.IDLE || state==State.PREVIEW
        }
        val notes=mutableListOf(ch.status)
        if(ch.ready&& !showChatOnAir)notes.add("Чат скрыт в видео")
        if(ch.follows.isNotEmpty()&&!showFollowersOnAir)notes.add("Подписки скрыты в видео")
        if(ch.followerStatus.isNotEmpty())notes.add(ch.followerStatus)
        for(row in ch.lines.takeLast(3)) notes.add("${row.login}: ${row.text}")
        chatInfo.text=notes.joinToString("\n")
    }

    private val liveTicker = object : Runnable {
        override fun run() {
            if(state!=State.LIVE)return
            val now=SystemClock.elapsedRealtime()
            if(clock.tick(now)) center("Подпишись на канал","Спасибо, что смотришь эфир",priority=false)
            else if(alert!=null) redraw()
            render.postDelayed(this,120)
        }
    }

    private fun center(title: String, detail: String, priority: Boolean) {
        val now=SystemClock.elapsedRealtime()
        val previous=alert
        if(previous!=null && previous.until>now && (!priority || previous.title=="Новая подписка"))return
        alert=CenterAlert(title,detail,now,now+6000L)
        feed?.cue()
        redraw()
    }

    private fun redraw() {
        if(engine==null || redrawQueued)return
        redrawQueued=true
        val wait=(100L-(SystemClock.elapsedRealtime()-lastVisualAt)).coerceAtLeast(0)
        render.postDelayed({
            redrawQueued=false
            val stream=engine ?: return@postDelayed
            val now=SystemClock.elapsedRealtime()
            val activeAlert=alert?.takeIf { it.until>now }
            val expired = activeAlert==null && alert!=null
            val animStep=activeAlert?.let { minOf(4L,(now-it.from)/100L,(it.until-now)/100L) }
            val chatVisible=showChatOnAir && chatSnapshot.ready
            val chat=if(chatVisible)chatSnapshot.lines.takeLast(4)else emptyList()
            val latest=if(showFollowersOnAir)chatSnapshot.follows else emptyList()
            val next=listOf(scene,chatVisible,chat,latest,activeAlert,animStep)
            if(next!=lastVisual) {
                lastVisual=next
                lastVisualAt=now
                val gl=stream.getGlInterface()
                if(scene==Scene.CAMERA && !chatVisible && latest.isEmpty() && activeAlert==null)gl.clearFilters()
                else gl.setFilter(ProgramArtwork.filter(scene,chatVisible,chat,latest,chatSnapshot.channel,activeAlert,now))
            }
            if(expired)alert=null
        },wait)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()
    private fun text(label: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = label
        textSize = size
        setTextColor(color)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        includeFontPadding = false
    }

    private fun shape(fill: Int, radius: Int, outline: Int? = null) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = radius.toFloat()
        if (outline != null) setStroke(dp(1), outline)
    }

    private fun button(label: String, primary: Boolean, click: () -> Unit) = Button(this).apply {
        text = label
        textSize = 12f
        stateListAnimator = null
        isAllCaps = false
        minWidth = 0
        minHeight = 0
        setPadding(dp(6), 0, dp(6), 0)
        setTextColor(ColorStateList(
            arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
            intArrayOf(Color.rgb(113, 120, 130), if (primary) Color.WHITE else ink),
        ))
        background = android.graphics.drawable.StateListDrawable().apply {
            addState(intArrayOf(-android.R.attr.state_enabled), shape(Color.rgb(36, 39, 43), dp(9)))
            addState(intArrayOf(android.R.attr.state_pressed), shape(if (primary) Color.rgb(153, 44, 58) else Color.rgb(51, 56, 63), dp(9)))
            addState(intArrayOf(), shape(if (primary) red else canvas, dp(9), if (primary) null else edge))
        }
        setOnClickListener { click() }
    }
}
