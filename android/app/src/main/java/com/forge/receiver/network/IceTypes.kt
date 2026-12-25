package com.forge.receiver.network

/** One network candidate from the PC. Plain data: the video connection itself is made by the WebView screens. */
data class IceCandidate(val sdpMid: String?, val sdpMLineIndex: Int, val sdp: String)

/** One STUN or TURN helper server the PC suggests for use away from home. */
data class IceServer(val urls: List<String>, val username: String?, val password: String?)
