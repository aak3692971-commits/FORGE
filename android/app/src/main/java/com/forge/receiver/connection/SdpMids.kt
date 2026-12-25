package com.forge.receiver.connection

/**
 * Maps between the media sections ("m=" lines) of an SDP and their `a=mid:` names.
 * An ICE candidate names its media section by mid and/or by m-line index; the PC's native stack only
 * reports the mid, so the phone fills in the index from the offer it received instead of guessing 0.
 */
object SdpMids {
    private fun sections(sdp: String): List<String?> {
        val mids = ArrayList<String?>()
        for (raw in sdp.split("\r\n", "\n")) {
            val line = raw.trim()
            if (line.startsWith("m=")) mids.add(null)
            else if (line.startsWith("a=mid:") && mids.isNotEmpty() && mids.last() == null) {
                mids[mids.size - 1] = line.removePrefix("a=mid:").trim()
            }
        }
        return mids
    }

    /** Index of the media section called [mid], or null if the SDP has none. */
    fun mlineIndex(sdp: String?, mid: String?): Int? {
        if (sdp.isNullOrEmpty() || mid.isNullOrEmpty()) return null
        val index = sections(sdp).indexOf(mid)
        return if (index >= 0) index else null
    }

    /** Name of the media section at [index], or null if unknown. */
    fun mid(sdp: String?, index: Int?): String? {
        if (sdp.isNullOrEmpty() || index == null || index < 0) return null
        return sections(sdp).getOrNull(index)
    }
}
