package com.forge.receiver

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.view.InputDevice
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import com.forge.receiver.debug.StreamLog
import com.forge.receiver.gameplay.ControlLayoutOps
import com.forge.receiver.gameplay.ControlLayoutStore
import com.forge.receiver.gameplay.PadStyle
import com.forge.receiver.network.LanDiscovery
import kotlin.math.abs
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import com.forge.receiver.library.GameCoverStore
import com.forge.receiver.library.GameDetailsStore
import com.forge.receiver.library.GameEntry
import com.forge.receiver.library.GameLibraryStore
import com.forge.receiver.network.HostConfigStore
import com.forge.receiver.network.PairingConfig
import com.forge.receiver.network.ReceiverSignalingCallbacks
import com.forge.receiver.network.ReceiverSignalingClient
import com.forge.receiver.scan.QrScanActivity
import com.forge.receiver.security.DeviceIdentity
import com.forge.receiver.update.PreparedUpdate
import com.forge.receiver.update.UpdateManager
import com.forge.receiver.update.WebBundle
import org.json.JSONObject
import com.forge.receiver.network.IceCandidate
import java.io.ByteArrayInputStream

/** Native shell: shows the zip-updatable screens and exposes a small, fixed set of actions to them. */
class ShellActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var bundle: WebBundle
    private var client: ReceiverSignalingClient? = null
    private val main = Handler(Looper.getMainLooper())
    private var lastStatus = "Not paired"
    private var streaming = false
    private var audioFocus: AudioFocusRequest? = null
    private var lastBackAt = 0L
    private val padAxisSent = HashMap<String, Float>()
    private val padDirsHeld = HashSet<String>()
    private val rollback = Runnable {
        if (bundle.rollbackIfPending()) { toast("Update failed. Previous version restored."); load() }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        bundle = WebBundle(this)
        bundle.rollbackIfPending() // an update that never reported ready before the app closed
        web = WebView(this)
        web.setBackgroundColor(0xFF07080D.toInt())
        web.overScrollMode = WebView.OVER_SCROLL_NEVER
        web.isLongClickable = false
        web.setOnLongClickListener { true }
        web.isHapticFeedbackEnabled = false
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true // lets the screens remember recently played games
        // Behave like an app, not a web page: no zoom, no text scaling, no scroll bars, no selection menu.
        web.settings.setSupportZoom(false)
        web.settings.builtInZoomControls = false
        web.settings.displayZoomControls = false
        web.settings.textZoom = 100
        web.settings.saveFormData = false
        web.isVerticalScrollBarEnabled = false
        web.isHorizontalScrollBarEnabled = false
        web.setOnApplyWindowInsetsListener { view, insets -> pushInsets(insets); view.onApplyWindowInsets(insets) }
        if (Build.VERSION.SDK_INT >= 28) {
            // Draw into the notch area on the short edges; the screens keep their content clear of it.
            window.attributes = window.attributes.also { it.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        }
        volumeControlStream = AudioManager.STREAM_MUSIC
        web.settings.allowFileAccess = false
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.settings.allowContentAccess = false
        web.addJavascriptInterface(Bridge(), "Forge")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = serve(request.url)
            // If the screen engine runs out of memory or crashes, Android would otherwise kill the whole app
            // mid-game. Returning true keeps the app alive; it is rebuilt from scratch and reconnects to the saved PC.
            override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                StreamLog.add("Screen engine stopped (crashed=${detail.didCrash()}); restarting")
                main.post { toast("The screen engine restarted"); recreate() }
                return true
            }
        }
        setContentView(web)
        load()
        if (!handlePairingIntent(intent)) HostConfigStore.load(this)?.let { connect(it) }
    }

    /** forge://pair links open this screen and start pairing. Returns true if the intent was one. */
    private fun handlePairingIntent(intent: Intent?): Boolean {
        val uri: Uri = intent?.data ?: return false
        if (uri.scheme != "forge" || uri.host != "pair") return false
        intent.data = null // a code works once, so a rebuilt screen must not offer the same link again
        try {
            val config = PairingConfig.parse(uri.toString())
            // Any app or web page can open a forge:// link, so nothing connects until the person says yes.
            android.app.AlertDialog.Builder(this)
                .setTitle("Pair with this PC?")
                .setMessage("A pairing link wants to connect this phone to the PC at ${config.addresses.first()}. Only continue if you opened it from your own FORGE PC.")
                .setPositiveButton("Pair") { _, _ -> connect(config) }
                .setNegativeButton("Cancel") { _, _ -> status("Pairing cancelled") }
                .show()
        } catch (error: Exception) {
            status(error.message ?: "The pairing link is invalid")
        }
        return true
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handlePairingIntent(intent)
    }

    private fun load() = web.loadUrl("https://forge.local/index.html")

    /** Every request is answered from the phone; nothing reaches the internet. */
    private fun serve(url: Uri): WebResourceResponse {
        val path = url.path.orEmpty().trimStart('/')
        val mime = when (path.substringAfterLast('.')) {
            "html" -> "text/html"; "js" -> "text/javascript"; "css" -> "text/css"
            "svg" -> "image/svg+xml"; "png" -> "image/png"; "jpg" -> "image/jpeg"; "webp" -> "image/webp"
            else -> "application/octet-stream"
        }
        val stream = if (url.host == "forge.local") bundle.open(path) else null
        return if (stream != null) WebResourceResponse(mime, "utf-8", stream)
        else WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }

    private fun status(message: String) = runOnUiThread {
        lastStatus = message
        web.evaluateJavascript("window.onStatus && onStatus(${JSONObject.quote(message)})", null)
    }

    private fun js(name: String, vararg args: String) = runOnUiThread {
        web.evaluateJavascript("window.$name && $name(${args.joinToString(",")})", null)
    }

    private fun dataUrl(bytes: ByteArray): String =
        "data:${GameDetailsStore.mimeOf(bytes)};base64,${android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)}"

    /** Games without DLC, pinned first, as the list the library screen draws. */
    private fun pushLibrary(games: List<GameEntry>) {
        val list = org.json.JSONArray()
        games.filter { !it.isDlc }
            .sortedWith(compareByDescending<GameEntry> { it.pinned }.thenBy { it.title.lowercase() })
            .forEach { game ->
                list.put(JSONObject().put("id", game.id).put("title", game.title).put("pinned", game.pinned)
                    .put("hasCover", game.hasCover)
                    .put("summary", game.summary.orEmpty()).put("developer", game.developer.orEmpty())
                    .put("year", game.releaseYear?.toString().orEmpty())
                    .put("genres", org.json.JSONArray(game.genres))
                    .put("rating", game.rating ?: JSONObject.NULL)
                    .put("reviews", org.json.JSONArray(game.ratings.map { it.text() })))
            }
        js("onLibrary", list.toString())
    }

    private fun openStream() {
        try { requireNotNull(client).openSession() }
        catch (error: Exception) { js("onStreamError", JSONObject.quote(error.message ?: "Could not start the stream")) }
    }

    /** Plain words for the reason codes the PC sends when it ends a stream. */
    private fun closeReasonText(reason: String): String = when (reason) {
        "stopped_on_pc" -> "The PC stopped the stream."
        "shutdown" -> "The PC is shutting down FORGE."
        "replaced" -> "Another stream took over."
        "capture_failed" -> "The PC could not capture the game's picture."
        "stream_failed", "failed" -> "The PC could not keep the stream running."
        "no_input_pipeline", "input_unavailable" -> "The PC could not accept controls, so it stopped the stream."
        "signaling_unavailable" -> "The PC lost its connection service."
        "remote_closed" -> "The connection was closed."
        "protocol_error" -> "The PC sent a message this phone could not verify, so the stream was stopped. Try again."
        else -> "The stream ended ($reason)."
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()

    /** "Device connected" for three seconds with a short chime, when a QR or PIN pairing completes. */
    private fun showDeviceConnected() {
        runOnUiThread {
            if (!isFinishing && !isDestroyed) {
                val box = android.app.AlertDialog.Builder(this)
                    .setTitle("\u2713 Device connected")
                    .setMessage("Your phone and PC are paired.")
                    .create()
                box.show()
                main.postDelayed({ if (!isDestroyed && box.isShowing) box.dismiss() }, 3_000L)
                try {
                    val tone = ToneGenerator(AudioManager.STREAM_MUSIC, 90)
                    tone.startTone(ToneGenerator.TONE_PROP_ACK, 300)
                    main.postDelayed({ tone.release() }, 700L)
                } catch (_: RuntimeException) {
                    // Some phones have no free tone channel; the box still shows.
                }
            }
        }
    }

    private fun connect(config: PairingConfig) {
        client?.stop()
        status("Connecting to your PC…")
        client = ReceiverSignalingClient(this, config, DeviceIdentity.load(this), object : ReceiverSignalingCallbacks {
            override fun onStatus(message: String) { status(message) }
            override fun onPaired(config: PairingConfig) { status("Paired and connected") }
            override fun onPairingCompleted() { showDeviceConnected() }
            override fun onLibrary(games: List<GameEntry>) {
                GameLibraryStore.save(this@ShellActivity, games)
                pushLibrary(games)
            }
            override fun onCover(gameId: String, bytes: ByteArray) {
                GameCoverStore.save(this@ShellActivity, gameId, bytes)
                js("onCover", JSONObject.quote(gameId), JSONObject.quote(dataUrl(bytes)))
            }
            override fun onDetails(gameId: String, details: JSONObject) {
                val json = details.toString()
                GameDetailsStore.saveDetails(this@ShellActivity, gameId, json)
                js("onDetails", JSONObject.quote(gameId), json)
            }
            override fun onCoverUnavailable() { js("onCoverFailed") }
            override fun onDetailsUnavailable() { js("onDetailsFailed") }
            override fun onShot(gameId: String, index: Int, bytes: ByteArray) {
                GameDetailsStore.saveShot(this@ShellActivity, gameId, index, bytes)
                js("onShot", JSONObject.quote(gameId), index.toString(), JSONObject.quote(dataUrl(bytes)))
            }
            override fun onShotUnavailable() { js("onShotFailed") }
            override fun onLaunchResult(requestId: String, ok: Boolean, error: String?) {
                if (ok) runOnUiThread { openStream() } else js("onStreamError", JSONObject.quote("The PC could not start that game"))
            }
            override fun onOffer(sessionId: String, sdp: String) { js("onOffer", JSONObject.quote(sessionId), JSONObject.quote(sdp)) }
            override fun onIce(sessionId: String, candidate: IceCandidate) {
                js("onIce", JSONObject.quote(candidate.sdp), JSONObject.quote(candidate.sdpMid ?: ""), candidate.sdpMLineIndex.toString())
            }
            override fun onSessionClosed(sessionId: String, reason: String) {
                StreamLog.add("session closed by PC", reason.take(60))
                js("onStreamError", JSONObject.quote(closeReasonText(reason)))
            }
            override fun onError(message: String) { status(message) }
        }).also { it.start() }
    }

    private fun pairWith(link: String, pin: String) {
        try {
            var config = PairingConfig.parse(link)
            if (config.pin == null) config = config.withPin(pin)
            connect(config)
        } catch (error: Exception) {
            status(error.message ?: "That pairing link is not valid")
        }
    }

    /** Opens the player built into FORGE (Moonlight's own screens, running inside this app). */
    private fun launchNativePlayer() {
        try {
            startActivity(Intent(this, com.limelight.PcView::class.java))
        } catch (e: Exception) {
            status("The built-in player could not start")
        }
    }

    inner class Bridge {
        @JavascriptInterface fun ready() { main.post {
            main.removeCallbacks(rollback); bundle.confirm(); status(lastStatus)
            // Show the last known library straight away; the PC's fresh list replaces it when connected.
            GameLibraryStore.load(this@ShellActivity).takeIf { it.isNotEmpty() }?.let { pushLibrary(it) }
        } }
        @JavascriptInterface fun pair(link: String, pin: String) { main.post { pairWith(link, pin) } }
        @JavascriptInterface fun scanQr() { main.post { startActivityForResult(Intent(this@ShellActivity, QrScanActivity::class.java), REQ_QR) } }
        @JavascriptInterface fun pickUpdate() { main.post {
            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), REQ_ZIP)
        } }
        @JavascriptInterface fun refresh() { main.post { client?.takeIf { it.isReady() }?.requestLibrary() } }
        @JavascriptInterface fun cover(gameId: String) { main.post {
            val file = GameCoverStore.file(this@ShellActivity, gameId)
            if (file != null && GameCoverStore.has(this@ShellActivity, gameId)) {
                js("onCover", JSONObject.quote(gameId), JSONObject.quote(dataUrl(file.readBytes())))
            } else if (client?.takeIf { it.isReady() }?.requestCover(gameId) != true) js("onCoverFailed")
        } }
        /** Sends the saved page at once (if any), then asks the PC for fresh details. */
        @JavascriptInterface fun details(gameId: String) { main.post {
            GameDetailsStore.loadDetails(this@ShellActivity, gameId)?.let { js("onDetails", JSONObject.quote(gameId), it) }
            if (client?.takeIf { it.isReady() }?.requestDetails(gameId) != true) js("onDetailsFailed")
        } }
        @JavascriptInterface fun shot(gameId: String, index: Int) { main.post {
            val file = GameDetailsStore.shotFile(this@ShellActivity, gameId, index)
            if (file != null && GameDetailsStore.hasShot(this@ShellActivity, gameId, index)) {
                js("onShot", JSONObject.quote(gameId), index.toString(), JSONObject.quote(dataUrl(file.readBytes())))
            } else if (client?.takeIf { it.isReady() }?.requestShot(gameId, index) != true) js("onShotFailed")
        } }
        @JavascriptInterface fun play(gameId: String) { main.post {
            if (client?.takeIf { it.isReady() }?.launchGame(gameId) == null) js("onStreamError", JSONObject.quote("The PC is not connected"))
        } }
        @JavascriptInterface fun answer(session: String, sdp: String) { main.post { client?.sendAnswer(session, sdp) } }
        @JavascriptInterface fun ice(session: String, sdp: String, mid: String, line: Int) { main.post { client?.sendIce(session, IceCandidate(mid, line, sdp)) } }
        @JavascriptInterface fun stopStream() { main.post { client?.closeSession("receiver_closed") } }
        /** STUN/TURN setup for the screens' video connection: none at home, the PC's helpers when away. */
        @JavascriptInterface fun networkSetup(): String = client?.streamNetworkJson() ?: "{}"
        /** Jitter and packet counters measured by the screens' video connection, passed on to the PC (signed). */
        @JavascriptInterface fun telemetry(session: String, jitterMs: Double, lost: Double, received: Double) {
            if (!jitterMs.isFinite() || !lost.isFinite() || !received.isFinite()) return
            main.post { client?.sendTelemetryReport(session, jitterMs, lost.toLong(), received.toLong()) }
        }
        @JavascriptInterface fun openPlayer() { main.post { launchNativePlayer() } }
        @JavascriptInterface fun version(): String = bundle.version()

        /** Pair with only the 6-digit PIN: find the PC on this Wi-Fi, then pair with the certificate it reports. */
        @JavascriptInterface fun pairPin(pin: String) { main.post { pairWithPin(pin) } }

        /** Adds one short line from the screens to the stream log (never SDP, PINs or keys). */
        @JavascriptInterface fun streamLog(stage: String, detail: String) { StreamLog.add("screen:" + stage.take(48), detail.take(200)) }

        /** Copies the phone's stream log plus the screens' own log so it can be pasted and sent. */
        @JavascriptInterface fun copyLog(screenLog: String): Boolean {
            return try {
                val text = "FORGE stream log\n" + StreamLog.dump() + "\n--- screens ---\n" + screenLog.take(20_000)
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("FORGE log", text))
                main.post { toast("Log copied") }
                true
            } catch (_: Exception) { main.post { toast("Could not copy the log") }; false }
        }

        /** The saved touch layout and pad style, as the screens draw them. */
        @JavascriptInterface fun controlLayout(): String {
            val layout = ControlLayoutStore.load(this@ShellActivity)
            val style = if (ControlLayoutStore.loadStyle(this@ShellActivity) == PadStyle.PS) "ps" else "xbox"
            return JSONObject().put("layout", JSONObject(ControlLayoutOps.toJson(layout))).put("style", style).toString()
        }

        /** Tells the shell a stream is playing: keeps the screen on, hides the system bars, takes sound focus, forwards controller input. */
        @JavascriptInterface fun setStreaming(on: Boolean) { main.post { applyStreaming(on) } }
    }

    @Suppress("DEPRECATION")
    private fun applyStreaming(on: Boolean) {
        streaming = on
        web.keepScreenOn = on
        if (on) { releasePadState(); requestSoundFocus() } else { releasePadState(); abandonSoundFocus() }
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let {
                if (on) { it.hide(WindowInsets.Type.systemBars()); it.systemBarsBehavior = android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE }
                else it.show(WindowInsets.Type.systemBars())
            }
        } else {
            window.decorView.systemUiVisibility = if (on) (View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_LAYOUT_STABLE) else View.SYSTEM_UI_FLAG_VISIBLE
        }
    }

    private fun requestSoundFocus() {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build())
                .setOnAudioFocusChangeListener { }.build()
            audioFocus = request
            val result = am.requestAudioFocus(request)
            StreamLog.add("sound focus", if (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) "granted" else "not granted ($result)")
        } catch (error: Exception) { StreamLog.add("sound focus failed", error.message.orEmpty().take(80)) }
    }

    private fun abandonSoundFocus() {
        try { audioFocus?.let { (getSystemService(Context.AUDIO_SERVICE) as AudioManager).abandonAudioFocusRequest(it) } } catch (_: Exception) {}
        audioFocus = null
    }

    /** Safe area (notch and system bars) in CSS pixels, so the screens keep their buttons clear of cut-outs and rounded corners. */
    @Suppress("DEPRECATION")
    private fun pushInsets(insets: WindowInsets) {
        val d = resources.displayMetrics.density
        var l = 0; var t = 0; var r = 0; var b = 0
        if (Build.VERSION.SDK_INT >= 30) {
            val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            l = i.left; t = i.top; r = i.right; b = i.bottom
        } else {
            l = insets.systemWindowInsetLeft
            t = insets.systemWindowInsetTop
            r = insets.systemWindowInsetRight
            b = insets.systemWindowInsetBottom
        }
        js("onInsets", (l / d).toString(), (t / d).toString(), (r / d).toString(), (b / d).toString())
    }

    private fun pairWithPin(pin: String) {
        if (!PairingConfig.PIN.matches(pin)) { status("Type the 6-digit PIN shown on your PC"); return }
        status("Looking for your PC on this Wi-Fi…")
        Thread {
            val found = LanDiscovery.findAll(this)
            runOnUiThread {
                when {
                    !LanDiscovery.isOnLocalNetwork(this) -> status("Connect to the same Wi-Fi as your PC, or use the pairing link")
                    found.isEmpty() -> status("No FORGE PC answered. Is it on, with pairing open, on this Wi-Fi? You can also use the pairing link.")
                    found.size > 1 -> status("More than one FORGE PC answered. Use the pairing link from the PC you want.")
                    else -> {
                        val pc = found.first()
                        connect(PairingConfig(listOf(pc.address), pc.port, pc.fingerprint, pc.hostId, pin, null, emptyList()))
                    }
                }
            }
        }.start()
    }

    // ---- Controller (gamepad) input: forwarded to the screens only while a stream is playing ----

    private fun isPadSource(source: Int) = (source and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD ||
        (source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK

    private fun padCode(keyCode: Int): String? = when (keyCode) {
        KeyEvent.KEYCODE_BUTTON_A -> "A"; KeyEvent.KEYCODE_BUTTON_B -> "B"
        KeyEvent.KEYCODE_BUTTON_X -> "X"; KeyEvent.KEYCODE_BUTTON_Y -> "Y"
        KeyEvent.KEYCODE_BUTTON_L1 -> "L1"; KeyEvent.KEYCODE_BUTTON_R1 -> "R1"
        KeyEvent.KEYCODE_BUTTON_L2 -> "L2"; KeyEvent.KEYCODE_BUTTON_R2 -> "R2"
        KeyEvent.KEYCODE_BUTTON_THUMBL -> "L3"; KeyEvent.KEYCODE_BUTTON_THUMBR -> "R3"
        KeyEvent.KEYCODE_BUTTON_SELECT -> "Select"; KeyEvent.KEYCODE_BUTTON_START -> "Start"
        KeyEvent.KEYCODE_DPAD_UP -> "DpadUp"; KeyEvent.KEYCODE_DPAD_DOWN -> "DpadDown"
        KeyEvent.KEYCODE_DPAD_LEFT -> "DpadLeft"; KeyEvent.KEYCODE_DPAD_RIGHT -> "DpadRight"
        else -> null
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (streaming && isPadSource(event.source)) {
            val code = padCode(event.keyCode)
            if (code != null) {
                if (event.repeatCount == 0) {
                    if (event.action == KeyEvent.ACTION_DOWN) js("onPad", JSONObject.quote(code), "true")
                    else if (event.action == KeyEvent.ACTION_UP) js("onPad", JSONObject.quote(code), "false")
                }
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if (streaming && isPadSource(event.source) && event.actionMasked == MotionEvent.ACTION_MOVE) {
            fun axis(code: String, value: Float, dead: Float) {
                val v = if (abs(value) < dead) 0f else value.coerceIn(-1f, 1f)
                val before = padAxisSent[code] ?: 0f
                if (abs(v - before) < 0.02f && !(v == 0f && before != 0f)) return
                padAxisSent[code] = v
                js("onPadAxis", JSONObject.quote(code), v.toString())
            }
            fun rightX() = if (abs(event.getAxisValue(MotionEvent.AXIS_Z)) >= abs(event.getAxisValue(MotionEvent.AXIS_RX))) event.getAxisValue(MotionEvent.AXIS_Z) else event.getAxisValue(MotionEvent.AXIS_RX)
            fun rightY() = if (abs(event.getAxisValue(MotionEvent.AXIS_RZ)) >= abs(event.getAxisValue(MotionEvent.AXIS_RY))) event.getAxisValue(MotionEvent.AXIS_RZ) else event.getAxisValue(MotionEvent.AXIS_RY)
            axis("LeftStickX", event.getAxisValue(MotionEvent.AXIS_X), 0.12f)
            axis("LeftStickY", event.getAxisValue(MotionEvent.AXIS_Y), 0.12f)
            axis("RightStickX", rightX(), 0.12f)
            axis("RightStickY", rightY(), 0.12f)
            // Triggers are buttons to the PC (like the on-screen triggers).
            val l2 = maxOf(event.getAxisValue(MotionEvent.AXIS_LTRIGGER), event.getAxisValue(MotionEvent.AXIS_BRAKE))
            val r2 = maxOf(event.getAxisValue(MotionEvent.AXIS_RTRIGGER), event.getAxisValue(MotionEvent.AXIS_GAS))
            padHold("L2", l2 > 0.5f); padHold("R2", r2 > 0.5f)
            // Many controllers report the D-pad as a "hat" axis instead of keys.
            val hx = event.getAxisValue(MotionEvent.AXIS_HAT_X); val hy = event.getAxisValue(MotionEvent.AXIS_HAT_Y)
            padHold("DpadLeft", hx < -0.5f); padHold("DpadRight", hx > 0.5f)
            padHold("DpadUp", hy < -0.5f); padHold("DpadDown", hy > 0.5f)
            return true
        }
        return super.dispatchGenericMotionEvent(event)
    }

    private fun padHold(code: String, down: Boolean) {
        if (down == padDirsHeld.contains(code)) return
        if (down) padDirsHeld.add(code) else padDirsHeld.remove(code)
        js("onPad", JSONObject.quote(code), down.toString())
    }

    private fun releasePadState() {
        padAxisSent.clear(); padDirsHeld.clear()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK || data == null) return
        if (requestCode == REQ_QR) data.getStringExtra(QrScanActivity.EXTRA_LINK)?.let { pairWith(it, "") }
        if (requestCode == REQ_ZIP) data.data?.let { uri ->
            Thread {
                try {
                    // An app patch (forge-update.json + APK) or a bare APK is verified and offered for install;
                    // anything else is tried as a screen bundle, which never needs an APK.
                    val app = try { UpdateManager.prepareFromFile(this, uri) { } }
                    catch (error: SecurityException) { if (error.message == UpdateManager.NOT_AN_APP_PACKAGE) null else throw error }
                    if (app != null) { runOnUiThread { confirmAppUpdate(app) }; return@Thread }
                    bundle.install(uri)
                    runOnUiThread { load(); main.postDelayed(rollback, 10_000) }
                } catch (error: Exception) {
                    runOnUiThread { toast("Update rejected: ${error.message}") }
                }
            }.start()
        }
    }

    /** The package is already verified (checksum, package name, signing certificate, newer version); the person decides. */
    private fun confirmAppUpdate(update: PreparedUpdate) {
        android.app.AlertDialog.Builder(this)
            .setTitle("Install FORGE ${update.versionName}?")
            .setMessage(update.notes.ifBlank { "A new version of the FORGE receiver is ready to install." })
            .setPositiveButton("Install") { _, _ ->
                if (!UpdateManager.canInstall(this)) {
                    toast("Allow FORGE to install updates, then pick the file again")
                    UpdateManager.openInstallPermission(this)
                } else UpdateManager.install(this, update.apk) { message -> runOnUiThread { toast(message) } }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    override fun onPause() {
        // Let go of every held button before the app leaves the screen, so nothing stays pressed on the PC.
        web.evaluateJavascript("window.onBackground && onBackground()", null)
        releasePadState()
        super.onPause()
    }

    override fun onBackPressed() {
        web.evaluateJavascript("window.onBack ? onBack() : false") { handled ->
            if (handled == "true") return@evaluateJavascript
            // At the home screen: a second press within 2 seconds leaves the app.
            val now = System.currentTimeMillis()
            if (now - lastBackAt < 2000) finish() else { lastBackAt = now; toast("Press back again to exit") }
        }
    }

    override fun onRestart() {
        super.onRestart()
        if (client == null) HostConfigStore.load(this)?.let { connect(it) }
    }

    /** Four fingers restores the built-in screens, even if an update broke the page. */
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_POINTER_DOWN && event.pointerCount == 4) {
            main.removeCallbacks(rollback); bundle.reset(); load(); toast("Built-in screens restored")
        }
        return super.dispatchTouchEvent(event)
    }

    override fun onDestroy() { abandonSoundFocus(); client?.stop(); web.destroy(); super.onDestroy() }

    private companion object { const val REQ_QR = 1; const val REQ_ZIP = 2 }
}
