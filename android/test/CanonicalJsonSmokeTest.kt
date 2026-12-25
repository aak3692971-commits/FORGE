import com.forge.receiver.network.CanonicalJson
import org.json.JSONObject

// Expected text is exactly what JavaScript's JSON.stringify writes (the PC signs and verifies that text).
// packages/shared/test/canonical-json.test.mjs on the PC checks the same strings against JSON.stringify.
// Needs org.json on the classpath (it ships with Android; add org.json:json for a plain JVM run).
private fun same(actual: String, expected: String) = check(actual == expected) { "Expected $expected but got $actual" }

fun main() {
    // "/" must NOT be escaped: every SDP has it (H264/90000, UDP/TLS/RTP/SAVPF).
    same(CanonicalJson.write("a=rtpmap:96 H264/90000"), "\"a=rtpmap:96 H264/90000\"")
    same(CanonicalJson.write("q\"uote \\ tab\t nl\n \u0001"), "\"q\\\"uote \\\\ tab\\t nl\\n \\u0001\"")
    same(CanonicalJson.write("é 日本 😀"), "\"é 日本 😀\"")

    // The two signed arrays, built the way ReceiverSignalingClient builds them.
    same(
        CanonicalJson.write(listOf("FORGE-auth", 1, "receiver", "ab".repeat(16), "nonce_-x")),
        "[\"FORGE-auth\",1,\"receiver\",\"${"ab".repeat(16)}\",\"nonce_-x\"]"
    )
    val data = JSONObject().put("type", "answer").put("sdp", "v=0\r\na=rtpmap:96 H264/90000\r\n")
    same(
        CanonicalJson.write(listOf("FORGE-session", 1, "sdp.answer", "from", "to", "sess_12345678", 7L, data)),
        "[\"FORGE-session\",1,\"sdp.answer\",\"from\",\"to\",\"sess_12345678\",7,{\"type\":\"answer\",\"sdp\":\"v=0\\r\\na=rtpmap:96 H264/90000\\r\\n\"}]"
    )

    // Numbers use JavaScript's format.
    same(CanonicalJson.write(JSONObject().put("a", 12.0).put("b", 12.5).put("c", 0.0001).put("d", 1.0E-7).put("e", 5L)),
        "{\"a\":12,\"b\":12.5,\"c\":0.0001,\"d\":1e-7,\"e\":5}")
    same(CanonicalJson.write(JSONObject().put("n", JSONObject.NULL).put("t", true)), "{\"n\":null,\"t\":true}")
    println("CanonicalJson OK")
}
