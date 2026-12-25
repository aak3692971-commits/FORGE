package com.forge.receiver.network

import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal

/**
 * Writes JSON exactly the way JavaScript's JSON.stringify does.
 *
 * Both sides of FORGE sign the text of a JSON array. The PC builds that text with JSON.stringify, but
 * Android's own JSON writer differs from it (it escapes "/" as "\/" and prints some numbers in another
 * form). Every SDP contains "/", so signing with Android's writer made every offer and answer fail
 * verification. Anything that is signed or verified on the phone must be written with this object.
 *
 * Rules (same as JSON.stringify): no spaces; keys in the order they were added; only the characters
 * `"` `\` and control characters below U+0020 are escaped; "/" and non-ASCII text are written as they are;
 * a lone surrogate is written as a lowercase \uXXXX escape; numbers use JavaScript's number format.
 */
object CanonicalJson {
    fun write(value: Any?): String = StringBuilder().also { append(it, value) }.toString()

    private fun append(out: StringBuilder, value: Any?) {
        if (value == null || value === JSONObject.NULL) { out.append("null"); return }
        when (value) {
            is String -> quote(out, value)
            is Boolean -> out.append(if (value) "true" else "false")
            is Number -> out.append(number(value))
            is JSONObject -> {
                out.append('{')
                var first = true
                val keys = value.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    if (!first) out.append(',')
                    first = false
                    quote(out, key)
                    out.append(':')
                    append(out, value.opt(key))
                }
                out.append('}')
            }
            is JSONArray -> {
                out.append('[')
                for (i in 0 until value.length()) {
                    if (i > 0) out.append(',')
                    append(out, value.opt(i))
                }
                out.append(']')
            }
            is List<*> -> {
                out.append('[')
                value.forEachIndexed { i, item ->
                    if (i > 0) out.append(',')
                    append(out, item)
                }
                out.append(']')
            }
            else -> quote(out, value.toString())
        }
    }

    private fun quote(out: StringBuilder, text: String) {
        out.append('"')
        var i = 0
        while (i < text.length) {
            val c = text[i]
            when {
                c == '"' -> out.append("\\\"")
                c == '\\' -> out.append("\\\\")
                c == '\b' -> out.append("\\b")
                c == '\u000C' -> out.append("\\f")
                c == '\n' -> out.append("\\n")
                c == '\r' -> out.append("\\r")
                c == '\t' -> out.append("\\t")
                c < ' ' -> out.append("\\u").append(hex4(c.code))
                Character.isHighSurrogate(c) && i + 1 < text.length && Character.isLowSurrogate(text[i + 1]) -> {
                    out.append(c).append(text[i + 1])
                    i++
                }
                Character.isSurrogate(c) -> out.append("\\u").append(hex4(c.code))
                else -> out.append(c)
            }
            i++
        }
        out.append('"')
    }

    private fun hex4(code: Int): String = Integer.toHexString(code).padStart(4, '0')

    private fun number(n: Number): String {
        if (n is Int || n is Long || n is Short || n is Byte) return n.toLong().toString()
        val d = n.toDouble()
        // JSON has no NaN or Infinity; JSON.stringify writes null for them.
        if (d.isNaN() || d.isInfinite()) return "null"
        if (d == 0.0) return "0"
        val limit = BigDecimal("1e21")
        val tiny = BigDecimal("1e-6")
        val value = BigDecimal(d.toString()).stripTrailingZeros()
        val magnitude = value.abs()
        if (magnitude >= tiny && magnitude < limit) return value.toPlainString()
        // JavaScript switches to exponent form outside 1e-6 .. 1e21, e.g. 1e-7 and 1.5e+21.
        val digits = value.unscaledValue().abs().toString()
        val exponent = digits.length - 1 - value.scale()
        val mantissa = if (digits.length == 1) digits else digits[0] + "." + digits.substring(1)
        val sign = if (value.signum() < 0) "-" else ""
        val expSign = if (exponent >= 0) "+" else "-"
        return sign + mantissa + "e" + expSign + Math.abs(exponent)
    }
}
