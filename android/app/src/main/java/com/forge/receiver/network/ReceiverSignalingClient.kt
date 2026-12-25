package com.forge.receiver.network

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import com.forge.receiver.connection.SdpMids
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import kotlin.math.min
import java.util.concurrent.atomic.AtomicLong

interface ReceiverSignalingCallbacks {
    fun onStatus(message: String)
    fun onPaired(config: PairingConfig)
    /** A scanned or typed code was accepted by the PC. Not called for silent reconnects. */
    fun onPairingCompleted() {}
    fun onLibrary(games: List<com.forge.receiver.library.GameEntry>) {}
    fun onCover(gameId: String, bytes: ByteArray) {}
    fun onCoverUnavailable() {}
    fun onDetails(gameId: String, details: JSONObject) {}
    fun onDetailsUnavailable() {}
    fun onShot(gameId: String, index: Int, bytes: ByteArray) {}
    fun onShotUnavailable() {}
    fun onLaunchResult(requestId: String, ok: Boolean, error: String?) {}
    fun onSessionAccepted(sessionId: String) {}
    fun onOffer(sessionId: String, sdp: String)
    fun onIce(sessionId: String, candidate: IceCandidate)
    fun onSessionClosed(sessionId: String, reason: String)
    fun onError(message: String)
}

/** WSS transport matching FORGE protocol v1. TLS trusts one exact SHA-256 certificate fingerprint. */
class ReceiverSignalingClient(
    private val context: Context,
    private var config: PairingConfig,
    private val identity: com.forge.receiver.security.DeviceIdentity,
    private val callbacks: ReceiverSignalingCallbacks
) {
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var lastLibraryRefreshMs = 0L
    private val random = SecureRandom()
    private val trustManager = PinnedCertificateTrustManager(config.fingerprintSha256)
    private val http = OkHttpClient.Builder()
        .sslSocketFactory(pinnedSslContext(trustManager).socketFactory, trustManager)
        // The persistent certificate pin is the identity check. Its SAN may contain an old LAN IP
        // after DHCP changes, so host-name matching is intentionally replaced by the same pin check.
        .hostnameVerifier { _, session ->
            try {
                val certificate = session.peerCertificates.firstOrNull() as? X509Certificate ?: return@hostnameVerifier false
                val actual = MessageDigest.getInstance("SHA-256").digest(certificate.encoded)
                    .joinToString("") { "%02x".format(it) }
                MessageDigest.isEqual(actual.toByteArray(), config.fingerprintSha256.toByteArray())
            } catch (_: Exception) { false }
        }
        .pingInterval(20, java.util.concurrent.TimeUnit.SECONDS)
        .build()

    @Volatile private var socket: WebSocket? = null
    private var addressIndex = 0
    private var currentTargetIndex = 0
    private var roundAttempts = 0
    /** True while connected through an address that only exists on a home network, i.e. the phone and PC share a router. */
    @Volatile var onHomeNetwork = false
        private set
    @Volatile private var hostIceServers: List<IceServer> = emptyList()
    @Volatile private var hostIceRelayOnly = false
    /** The PC's latest offer, kept only to translate ICE media-section names into indexes. */
    @Volatile private var remoteOfferSdp: String? = null
    // Home addresses answer in a moment or not at all, so give up on them quickly and try the next route.
    private val quickHttp by lazy { http.newBuilder().connectTimeout(3, java.util.concurrent.TimeUnit.SECONDS).build() }

    private data class Target(val host: String, val port: Int, val home: Boolean)
    private fun targets(): List<Target> =
        config.addresses.map { Target(it, config.port, PairingConfig.isHomeNetworkAddress(it)) } +
            config.awayAddresses.map { a ->
                val host = a.substringBefore(':')
                Target(host, a.substringAfter(':', "").toIntOrNull() ?: config.port, PairingConfig.isHomeNetworkAddress(host))
            }

    /** Network helpers for the video connection: none at home (direct, works without internet); the PC's helpers otherwise. */
    fun streamNetworkSetup(): Pair<List<IceServer>, Boolean> {
        if (onHomeNetwork) return emptyList<IceServer>() to false
        val servers = hostIceServers.ifEmpty { listOf(IceServer(listOf("stun:stun.l.google.com:19302"), null, null)) }
        return servers to hostIceRelayOnly
    }

    /**
     * The same network setup as JSON for the screens' RTCPeerConnection: {"iceServers":[{urls,username,credential}],
     * "iceTransportPolicy":"all"|"relay"}. The video connection is made by the WebView, so it needs this
     * to reach the PC from outside the home network.
     */
    fun streamNetworkJson(): String {
        val (servers, relayOnly) = streamNetworkSetup()
        val list = org.json.JSONArray()
        servers.forEach { server ->
            val item = JSONObject().put("urls", org.json.JSONArray(server.urls))
            if (!server.username.isNullOrEmpty() && !server.password.isNullOrEmpty()) {
                item.put("username", server.username).put("credential", server.password)
            }
            list.put(item)
        }
        return JSONObject().put("iceServers", list).put("iceTransportPolicy", if (relayOnly) "relay" else "all").toString()
    }

    /** Ask the PC which helper servers to use when the phone is not at home. */
    fun requestNetworkSetup(): Boolean {
        if (!authenticated || !paired) return false
        return sendRaw("config.get", JSONObject().put("to", config.hostDeviceId))
    }

    private fun parseIceServers(arr: org.json.JSONArray?): List<IceServer> {
        if (arr == null) return emptyList()
        val out = ArrayList<IceServer>()
        for (i in 0 until minOf(arr.length(), 8)) {
            val o = arr.optJSONObject(i) ?: continue
            val urls = ArrayList<String>()
            when (val raw = o.opt("urls")) {
                is String -> urls.add(raw)
                is org.json.JSONArray -> for (j in 0 until minOf(raw.length(), 8)) raw.optString(j).takeIf { it.isNotBlank() }?.let { urls.add(it) }
            }
            val valid = urls.filter { it.length <= 255 && Regex("^(stuns?|turns?):", RegexOption.IGNORE_CASE).containsMatchIn(it) }
            if (valid.isEmpty()) continue
            val user = o.optString("username"); val pass = o.optString("credential")
            val hasLogin = user.isNotEmpty() && pass.isNotEmpty()
            out.add(IceServer(valid, if (hasLogin) user else null, if (hasLogin) pass else null))
        }
        return out
    }
    private var retryCount = 0
    @Volatile private var stopped = false
    @Volatile private var authenticated = false
    @Volatile private var paired = config.pin == null && config.hostPublicKey != null
    @Volatile private var hostPublicKey: String? = config.hostPublicKey
    private val outboundSequence = AtomicLong(0L)
    @Volatile private var activeSessionId: String? = null
    private val inboundSequences = mutableMapOf<String, Long>()

    fun start() {
        if (!stopped && socket != null) return
        stopped = false
        connectNextAddress()
    }

    fun isReady(): Boolean = authenticated && paired
    fun isPaired(): Boolean = paired
    fun currentSessionId(): String? = activeSessionId

    /** Ask the PC for its current game list (metadata only). */
    fun requestLibrary(): Boolean {
        if (!authenticated || !paired) return false
        return sendRaw("library.get", JSONObject().put("to", config.hostDeviceId))
    }

    /** Ask the PC for one small cover image. The answer arrives through [ReceiverSignalingCallbacks.onCover]. */
    fun requestCover(gameId: String): Boolean {
        if (!authenticated || !paired) return false
        return sendRaw("cover.get", JSONObject().put("to", config.hostDeviceId).put("gameId", gameId))
    }

    /** Ask the PC for the full details of one game (description, requirements, ratings...). Answer: [ReceiverSignalingCallbacks.onDetails]. */
    fun requestDetails(gameId: String): Boolean {
        if (!authenticated || !paired) return false
        return sendRaw("game.details.get", JSONObject().put("to", config.hostDeviceId).put("gameId", gameId))
    }

    /** Ask the PC for one screenshot (1-based). Answer: [ReceiverSignalingCallbacks.onShot]. */
    fun requestShot(gameId: String, index: Int): Boolean {
        if (!authenticated || !paired) return false
        return sendRaw("shot.get", JSONObject().put("to", config.hostDeviceId).put("gameId", gameId).put("index", index))
    }

    /** Ask the PC to start a verified game by its ID (never a file path). Returns the request ID, or null if not connected. */
    fun launchGame(gameId: String): String? {
        if (!authenticated || !paired) return null
        val bytes = ByteArray(9).also(random::nextBytes)
        val requestId = "req_" + Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val ok = sendRaw("game.launch", JSONObject().put("to", config.hostDeviceId).put("gameId", gameId).put("requestId", requestId))
        return if (ok) requestId else null
    }

    @Synchronized
    fun openSession(): String {
        check(authenticated && paired) { "Connect to the paired PC first" }
        check(activeSessionId == null) { "A session is already active" }
        val bytes = ByteArray(18).also(random::nextBytes)
        val suffix = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val sessionId = "sess_$suffix"
        activeSessionId = sessionId
        inboundSequences[sessionId] = -1L
        val data = JSONObject().put("requestedAt", System.currentTimeMillis())
        if (!sendSigned("session.open", sessionId, config.hostDeviceId, data)) {
            activeSessionId = null
            throw IllegalStateException("Could not send session request")
        }
        callbacks.onStatus("Requesting a session from the PC…")
        return sessionId
    }

    fun sendAnswer(sessionId: String, sdp: String) {
        requireActive(sessionId)
        require(sdp.isNotBlank() && sdp.length <= 256 * 1024)
        val data = JSONObject().put("type", "answer").put("sdp", sdp)
        if (!sendSigned("sdp.answer", sessionId, config.hostDeviceId, data)) {
            callbacks.onError("Could not send the WebRTC answer")
        }
    }

    fun sendIce(sessionId: String, candidate: IceCandidate) {
        if (activeSessionId != sessionId) return
        val inner = JSONObject().put("candidate", candidate.sdp)
        // An empty name would be taken literally by the PC; leave it out so the PC finds the section by index.
        candidate.sdpMid?.takeIf { it.isNotBlank() }?.let { inner.put("sdpMid", it) }
        inner.put("sdpMLineIndex", candidate.sdpMLineIndex)
        val data = JSONObject().put("candidate", inner)
        if (!sendSigned("ice.candidate", sessionId, config.hostDeviceId, data)) {
            callbacks.onError("Could not send a network candidate")
        }
    }

    @Synchronized
    fun sendTelemetryReport(sessionId: String, jitterMs: Double, packetsLost: Long, packetsReceived: Long) {
        if (activeSessionId != sessionId || !authenticated || socket == null) return
        if (!jitterMs.isFinite() || jitterMs < 0.0 || jitterMs > 60_000.0 ||
            packetsLost !in 0L..1_000_000_000L || packetsReceived !in 0L..1_000_000_000L) return
        val data = JSONObject()
            .put("jitterMs", jitterMs)
            .put("packetsLost", packetsLost)
            .put("packetsReceived", packetsReceived)
        sendSigned("telemetry.report", sessionId, config.hostDeviceId, data)
    }

    @Synchronized
    fun closeSession(reason: String = "receiver_closed") {
        val sessionId = activeSessionId ?: return
        try { sendSigned("session.close", sessionId, config.hostDeviceId, JSONObject().put("reason", reason)) }
        finally {
            activeSessionId = null
            inboundSequences.remove(sessionId)
            callbacks.onSessionClosed(sessionId, reason)
        }
    }

    fun stop() {
        closeSession("receiver_stopped")
        stopped = true
        authenticated = false
        main.removeCallbacksAndMessages(null)
        try { socket?.close(1000, "receiver stopped") } catch (_: Exception) {}
        socket = null
        http.dispatcher.cancelAll()
        http.connectionPool.evictAll()
        http.dispatcher.executorService.shutdown()
    }

    private fun connectNextAddress() {
        val all = targets()
        if (stopped || all.isEmpty()) return
        // Home addresses first; outside addresses are only tried when nothing at home answers.
        val ordered = all.sortedByDescending { it.home }
        val index = addressIndex % ordered.size
        val target = ordered[index]
        currentTargetIndex = index
        addressIndex = (index + 1) % ordered.size
        authenticated = false
        onHomeNetwork = target.home
        callbacks.onStatus("Connecting to your PC…")
        val request = Request.Builder().url("wss://${target.host}:${target.port}").build()
        val client = if (target.home) quickHttp else http
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (stopped) { webSocket.close(1000, "stopped"); return }
                retryCount = 0
                roundAttempts = 0
                // Next time, start with the route that just worked.
                addressIndex = currentTargetIndex
                callbacks.onStatus("Connecting to your PC…")
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                var messageType = ""
                val wasAuthenticated = authenticated
                try {
                    val message = JSONObject(text)
                    messageType = message.optString("type")
                    handleServerMessage(message)
                }
                catch (error: Exception) {
                    Log.w(TAG, "Rejected malformed signaling message", error)
                    // Only a failure while proving who the PC is (or an identity error) is fatal. A bad or
                    // late message during normal use must not switch reconnecting off for good.
                    val fatal = !wasAuthenticated || error is SecurityException || messageType == "auth.ok" || messageType == "pair.accept"
                    if (!fatal) { recoverFromBadMessage(messageType, error); return }
                    stopped = true
                    authenticated = false
                    val interrupted = activeSessionId
                    activeSessionId = null
                    if (interrupted != null) {
                        inboundSequences.remove(interrupted)
                        callbacks.onSessionClosed(interrupted, "protocol_error")
                    }
                    callbacks.onError(error.message ?: "The PC sent an invalid signaling message")
                    webSocket.close(1008, "invalid FORGE signaling message")
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (socket === webSocket) socket = null
                if (!stopped) scheduleReconnect("Connection closed")
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (socket === webSocket) socket = null
                if (!stopped) {
                    val detail = if (t is javax.net.ssl.SSLPeerUnverifiedException || t is CertificateException) {
                        "The PC certificate did not match the pairing fingerprint"
                    } else "Could not reach the PC: ${t.message ?: "network error"}"
                    callbacks.onStatus(detail)
                    scheduleReconnect(detail)
                }
            }
        })
    }

    /** A bad message while connected: end the stream it belonged to, keep the connection to the PC. */
    private fun recoverFromBadMessage(type: String, error: Exception) {
        if (type in SESSION_MESSAGE_TYPES && activeSessionId != null) {
            try { closeSession("protocol_error") } catch (_: Exception) {}
        }
        callbacks.onError(error.message ?: "The PC sent an unexpected message")
    }

    private fun scheduleReconnect(message: String) {
        if (authenticated) {
            val interrupted = activeSessionId
            if (interrupted != null) {
                activeSessionId = null
                inboundSequences.remove(interrupted)
                callbacks.onSessionClosed(interrupted, "signaling_disconnected")
            }
        }
        authenticated = false
        // Try every known route once in quick succession, then back off.
        val routes = targets().size
        val delay = if (routes > 1 && roundAttempts < routes - 1) 300L else min(30_000L, 1_000L * (1L shl min(retryCount, 5)))
        roundAttempts += 1
        retryCount += 1
        callbacks.onStatus("$message. Trying again…")
        main.removeCallbacks(reconnectAction)
        main.postDelayed(reconnectAction, delay)
    }

    private val reconnectAction = Runnable { connectNextAddress() }

    /** A refused code ends this attempt for good, so a reconnect cannot slip in on an earlier pairing. */
    private fun abandonPairing() {
        stopped = true
        authenticated = false
        main.removeCallbacks(reconnectAction)
        try { socket?.close(1000, "pairing refused") } catch (_: Exception) {}
    }

    @Synchronized
    private fun handleServerMessage(message: JSONObject) {
        val type = message.optString("type")
        val payload = message.optJSONObject("payload") ?: JSONObject()
        when (type) {
            "hello" -> {
                val nonce = payload.optString("nonce")
                require(nonce.isNotBlank()) { "Server omitted its authentication nonce" }
                val signature = identity.sign(authBytes("receiver", identity.deviceId, nonce))
                val auth = JSONObject()
                    .put("role", "receiver")
                    .put("deviceId", identity.deviceId)
                    .put("publicKey", identity.publicKey)
                    .put("name", android.os.Build.MODEL?.take(48) ?: "Android receiver")
                    .put("targetHostId", config.hostDeviceId)
                    .put("signature", signature)
                sendRaw("auth", auth)
            }
            "auth.ok" -> {
                require(payload.optString("deviceId") == identity.deviceId && payload.optString("role") == "receiver") {
                    "The signaling server authenticated a different receiver identity"
                }
                val host = payload.optJSONObject("host") ?: throw SecurityException("Server did not identify the paired PC")
                val hostId = host.optString("deviceId")
                val publicKey = host.optString("publicKey")
                require(hostId == config.hostDeviceId) { "Connected to a different FORGE PC" }
                require(deviceIdFromPublicKey(publicKey) == hostId) { "PC identity does not match its device ID" }
                val previous = hostPublicKey
                require(previous == null || previous == publicKey) { "The PC identity changed; pair it again from the desktop" }
                hostPublicKey = publicKey
                authenticated = true
                // A typed or scanned code is always checked by the PC, even when it already trusts this phone.
                // Only a silent reconnect (no code) may rely on the earlier pairing.
                if (config.pin == null && host.optBoolean("paired", false)) {
                    host.optJSONArray("library")?.let { arr -> callbacks.onLibrary(parseLibrary(arr)) }
                    config = config.withTrustedHost(publicKey)
                    HostConfigStore.save(context, config)
                    paired = true
                    callbacks.onPaired(config)
                    requestNetworkSetup()
                    callbacks.onStatus("Paired PC connected securely")
                } else if (config.pin != null) {
                    sendRaw("pair.request", JSONObject().put("pin", config.pin))
                    callbacks.onStatus("Identity verified. Sending the one-time pairing PIN…")
                } else {
                    throw SecurityException("This PC no longer has a pairing grant for this phone")
                }
            }
            "pair.accept" -> {
                require(authenticated && payload.optString("hostId") == config.hostDeviceId) { "Pairing response came from the wrong PC" }
                val publicKey = requireNotNull(hostPublicKey) { "PC identity is missing" }
                config = config.withTrustedHost(publicKey)
                HostConfigStore.save(context, config)
                paired = true
                callbacks.onPaired(config)
                requestNetworkSetup()
                requestLibrary()
                callbacks.onStatus("Paired and connected")
                callbacks.onPairingCompleted()
            }
            "pair.reject" -> {
                abandonPairing()
                callbacks.onError("The PC declined this pairing request")
            }
            "library.list" -> {
                require(authenticated && paired && payload.optString("hostId") == config.hostDeviceId) { "Library came from the wrong PC" }
                payload.optJSONArray("games")?.let { arr -> callbacks.onLibrary(parseLibrary(arr)) }
            }
            "host.config" -> {
                require(authenticated && paired && payload.optString("hostId") == config.hostDeviceId) { "Network setup came from the wrong PC" }
                hostIceServers = parseIceServers(payload.optJSONArray("iceServers"))
                hostIceRelayOnly = payload.optString("iceTransportPolicy") == "relay" && hostIceServers.any { s -> s.urls.any { it.startsWith("turn", true) } }
            }
            "library.changed" -> {
                // The PC says its game list changed. It carries no data; ask for the new list (at most once per 2 s).
                require(authenticated && paired && payload.optString("hostId") == config.hostDeviceId) { "Library notice came from the wrong PC" }
                val now = android.os.SystemClock.elapsedRealtime()
                if (now - lastLibraryRefreshMs >= 2_000L) { lastLibraryRefreshMs = now; requestLibrary() }
            }
            "cover.data" -> {
                require(authenticated && paired) { "Cover arrived before the PC was verified" }
                val gameId = payload.optString("gameId")
                val bytes = try { Base64.decode(payload.optString("data"), Base64.DEFAULT) } catch (_: IllegalArgumentException) { ByteArray(0) }
                if (bytes.isNotEmpty() && bytes.size <= 1_000_000) callbacks.onCover(gameId, bytes) else callbacks.onCoverUnavailable()
            }
            "game.details" -> {
                require(authenticated && paired) { "Details arrived before the PC was verified" }
                val details = payload.optJSONObject("details")
                if (details != null && payload.optString("gameId").isNotEmpty()) callbacks.onDetails(payload.optString("gameId"), details)
                else callbacks.onDetailsUnavailable()
            }
            "shot.data" -> {
                require(authenticated && paired) { "Screenshot arrived before the PC was verified" }
                val bytes = try { Base64.decode(payload.optString("data"), Base64.DEFAULT) } catch (_: IllegalArgumentException) { ByteArray(0) }
                val index = payload.optInt("index", 0)
                if (bytes.isNotEmpty() && bytes.size <= 1_000_000 && index in 1..12) callbacks.onShot(payload.optString("gameId"), index, bytes) else callbacks.onShotUnavailable()
            }
            "game.launch.result" -> {
                require(authenticated && paired && payload.optString("from") == config.hostDeviceId) { "Launch result came from the wrong PC" }
                val requestId = payload.optString("requestId")
                val ok = payload.optBoolean("ok", false)
                callbacks.onLaunchResult(requestId, ok, if (ok) null else payload.optString("error", "launch_failed"))
            }
            "session.accepted" -> {
                val sessionId = payload.optString("sessionId")
                require(payload.optString("hostId") == config.hostDeviceId) { "Session response came from a different PC" }
                if (sessionId == activeSessionId) callbacks.onSessionAccepted(sessionId)
            }
            "sdp.offer", "ice.candidate", "session.close", "session.state" -> handleSignedSessionMessage(type, payload)
            "error" -> {
                val code = payload.optString("code", "signaling_error")
                if (code == "cover_unavailable") { callbacks.onCoverUnavailable(); return }
                if (code == "details_unavailable") { callbacks.onDetailsUnavailable(); return }
                if (code == "shot_unavailable") { callbacks.onShotUnavailable(); return }
                if (code in SESSION_FAILURE_CODES) {
                    val interrupted = activeSessionId
                    if (interrupted != null) {
                        activeSessionId = null
                        inboundSequences.remove(interrupted)
                        callbacks.onSessionClosed(interrupted, code)
                    }
                }
                if (!paired && config.pin != null && code in PAIRING_FAILURE_CODES) abandonPairing()
                callbacks.onError(errorText(code))
            }
        }
    }

    @Synchronized
    private fun handleSignedSessionMessage(type: String, payload: JSONObject) {
        val sessionId = payload.optString("sessionId")
        val from = payload.optString("from")
        val to = payload.optString("to")
        val sequence = payload.optLong("sequence", -1L)
        val timestamp = payload.optLong("timestamp", -1L)
        val signature = payload.optString("signature")
        val data = payload.optJSONObject("data") ?: throw SecurityException("Session payload is malformed")
        val publicKey = hostPublicKey ?: throw SecurityException("The PC identity has not been verified")
        // The PC may still send a few network candidates after this phone ended the session. Ignore them quietly.
        if (sessionId != activeSessionId) return
        require(from == config.hostDeviceId && to == identity.deviceId) {
            "Signaling message belongs to another peer"
        }
        // The timestamp is the PC's clock and is not signed, so it is not compared with this phone's clock:
        // two devices whose clocks differ by minutes must still be able to stream. The sequence number
        // (strictly increasing, signed) is what stops replayed messages.
        require(sequence in 0L..MAX_SAFE_INTEGER && timestamp >= 0L) {
            "Signaling message has an invalid sequence"
        }
        val previous = inboundSequences[sessionId] ?: -1L
        require(sequence > previous) { "Repeated or out-of-order signaling message" }
        val bytes = sessionSignatureBytes(type, from, to, sessionId, sequence, data)
        require(com.forge.receiver.security.verifyEd25519(publicKey, bytes, signature)) {
            "The PC's signaling signature is invalid"
        }
        inboundSequences[sessionId] = sequence

        when (type) {
            "sdp.offer" -> {
                val sdp = data.optString("sdp")
                require(sdp.isNotBlank() && sdp.length <= 256 * 1024 && sdp.contains("v=0")) { "The PC sent an invalid WebRTC offer" }
                remoteOfferSdp = sdp
                callbacks.onOffer(sessionId, sdp)
            }
            "ice.candidate" -> {
                val candidate = data.optJSONObject("candidate") ?: throw IllegalArgumentException("Network candidate is missing")
                val value = candidate.optString("candidate")
                require(value.isNotBlank() && value.length <= 8192) { "Network candidate is invalid" }
                val declaredMid = candidate.optString("sdpMid").takeIf { it.isNotBlank() && it != "null" }
                val declaredLine = (candidate.opt("sdpMLineIndex") as? Number)?.toInt()
                require(declaredLine == null || declaredLine >= 0) { "Network candidate index is invalid" }
                // The PC may send only the media-section name. Look its position up in the offer rather than assuming 0.
                val offer = remoteOfferSdp
                val line = SdpMids.mlineIndex(offer, declaredMid) ?: declaredLine ?: 0
                val mid = declaredMid ?: SdpMids.mid(offer, declaredLine)
                callbacks.onIce(sessionId, IceCandidate(mid, line, value))
            }
            "session.close" -> {
                val reason = data.optString("reason", "host_closed")
                activeSessionId = null
                inboundSequences.remove(sessionId)
                callbacks.onSessionClosed(sessionId, reason)
            }
            "session.state" -> {
                val state = data.optString("state")
                if (state == "closed" || state == "disconnected") {
                    activeSessionId = null
                    inboundSequences.remove(sessionId)
                    callbacks.onSessionClosed(sessionId, state)
                }
            }
        }
    }

    private fun sendRaw(type: String, payload: JSONObject): Boolean {
        val current = socket ?: return false
        val sequence = outboundSequence.incrementAndGet()
        val envelope = JSONObject()
            .put("protocol", "FORGE")
            .put("version", 1)
            .put("type", type)
            .put("sessionId", CONTROL_SESSION_ID)
            .put("sequence", sequence)
            .put("timestamp", System.currentTimeMillis())
            .put("payload", payload)
        return current.send(envelope.toString())
    }

    private fun sendSigned(type: String, sessionId: String, peerId: String, data: JSONObject): Boolean {
        if (!authenticated || socket == null) return false
        val sequence = outboundSequence.incrementAndGet()
        val signature = identity.sign(sessionSignatureBytes(type, identity.deviceId, peerId, sessionId, sequence, data))
        val payload = JSONObject()
            .put("sessionId", sessionId)
            .put("to", peerId)
            .put("sequence", sequence)
            .put("timestamp", System.currentTimeMillis())
            .put("from", identity.deviceId)
            .put("data", data)
            .put("signature", signature)
        val envelope = JSONObject()
            .put("protocol", "FORGE")
            .put("version", 1)
            .put("type", type)
            .put("sessionId", CONTROL_SESSION_ID)
            .put("sequence", sequence)
            .put("timestamp", System.currentTimeMillis())
            .put("payload", payload)
        return socket?.send(envelope.toString()) == true
    }

    private fun requireActive(sessionId: String) {
        check(activeSessionId == sessionId) { "No active session" }
    }

    /** Signed bytes are written with [CanonicalJson] so they match the PC's JSON.stringify exactly. */
    private fun authBytes(role: String, deviceId: String, nonce: String): ByteArray =
        CanonicalJson.write(listOf("FORGE-auth", 1, role, deviceId, nonce)).toByteArray(Charsets.UTF_8)

    private fun sessionSignatureBytes(
        type: String,
        from: String,
        to: String,
        sessionId: String,
        sequence: Long,
        data: JSONObject
    ): ByteArray = CanonicalJson.write(listOf("FORGE-session", 1, type, from, to, sessionId, sequence, data))
        .toByteArray(Charsets.UTF_8)

    private fun deviceIdFromPublicKey(encoded: String): String {
        val bytes = Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        require(bytes.size == 32) { "PC public key is malformed" }
        return MessageDigest.getInstance("SHA-256").digest(bytes).take(16)
            .joinToString("") { "%02x".format(it) }
    }

    private fun parseLibrary(arr: JSONArray): List<com.forge.receiver.library.GameEntry> =
        (0 until minOf(arr.length(), 200)).mapNotNull { i -> arr.optJSONObject(i)?.let { g -> com.forge.receiver.library.GameEntry.fromJson(g) } }

    private fun errorText(code: String): String = when (code) {
        "game_not_found" -> "That game is no longer in the PC's library."
        "launch_failed" -> "The PC could not start that game."
        "invalid_pin", "pair_failed" -> "The pairing PIN is invalid or has expired. Generate a new one on the PC."
        "rate_limited" -> "Too many pairing attempts. Wait before trying again."
        "peer_offline", "host_unavailable" -> "The PC is not available on this network."
        "revoked" -> "This device's pairing was revoked by the PC."
        "session_rejected" -> "The PC rejected the session request. Pair this device again if needed."
        else -> "Signaling error: $code"
    }

    private class PinnedCertificateTrustManager(private val expectedFingerprint: String) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            throw CertificateException("Client certificates are not accepted")
        }

        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            val certificate = chain?.firstOrNull() ?: throw CertificateException("Server certificate is missing")
            certificate.checkValidity()
            val actual = MessageDigest.getInstance("SHA-256").digest(certificate.encoded)
                .joinToString("") { "%02x".format(it) }
            if (!MessageDigest.isEqual(actual.toByteArray(), expectedFingerprint.toByteArray())) {
                throw CertificateException("Server certificate fingerprint mismatch")
            }
        }

        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    private fun pinnedSslContext(manager: X509TrustManager): SSLContext = SSLContext.getInstance("TLS").apply {
        init(null, arrayOf(manager), SecureRandom())
    }

    companion object {
        private const val TAG = "FORGE-Signaling"
        private const val CONTROL_SESSION_ID = "control_0001"
        private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
        private val SESSION_MESSAGE_TYPES = setOf("sdp.offer", "ice.candidate", "session.close", "session.state")
        private val PAIRING_FAILURE_CODES = setOf("invalid_pin", "pair_failed", "rate_limited")
        private val SESSION_FAILURE_CODES = setOf("session_rejected", "peer_offline", "relay_rejected")
    }
}
