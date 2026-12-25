package com.forge.receiver.debug

import android.util.Log
import java.text.SimpleDateFormat
import java.util.ArrayDeque
import java.util.Date
import java.util.Locale

/**
 * Small in-memory log of the stream stages (offer, answer, ICE, tracks, first frame, stats).
 * It also goes to Logcat under the tag FORGE-STREAM. The person can copy it from Settings and send it back.
 * It never stores keys, PINs, tokens or SDP text, only stage names and short facts.
 */
object StreamLog {
    private const val TAG = "FORGE-STREAM"
    private const val MAX_LINES = 300
    private val lines = ArrayDeque<String>()
    private val clock = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)

    @Synchronized
    fun add(stage: String, detail: String = "") {
        val line = "${clock.format(Date())} $stage" + if (detail.isBlank()) "" else " | $detail"
        Log.i(TAG, line)
        if (lines.size >= MAX_LINES) lines.removeFirst()
        lines.addLast(line)
    }

    @Synchronized
    fun dump(): String = if (lines.isEmpty()) "No stream activity yet." else lines.joinToString("\n")

    @Synchronized
    fun clear() = lines.clear()
}
