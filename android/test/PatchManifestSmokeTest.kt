import com.forge.receiver.update.PatchManifest

private fun rejects(json: String, needle: String) {
    try { PatchManifest.parse(json, 200L * 1024 * 1024) } catch (e: IllegalArgumentException) {
        check(e.message!!.contains(needle)) { "Expected '$needle' in '${e.message}'" }; return
    }
    error("Expected rejection containing '$needle'")
}

private fun apk(abi: String, path: String, sha: String = "a".repeat(64), size: Long = 10) =
    """{"abi":"$abi","path":"$path","sha256":"$sha","size":$size}"""

private fun manifest(vararg apks: String, extra: String = "") =
    """{"schema":1,"product":"FORGE-Receiver","versionCode":11,"versionName":"0.0.2","notes":"n","apks":[${apks.joinToString(",")}]$extra}"""

// Needs org.json on the classpath (it ships with Android; add org.json:json for a plain JVM run).
fun main() {
    val m = PatchManifest.parse(manifest(apk("arm64-v8a", "apk/a.apk"), apk("universal", "apk/u.apk")), 1L shl 28)
    check(m.versionCode == 11L && m.apks.size == 2)

    // CPU selection prefers the phone's own ABI order, then falls back to universal.
    check(m.chooseApk(listOf("arm64-v8a", "armeabi-v7a")).abi == "arm64-v8a")
    check(m.chooseApk(listOf("x86_64")).abi == "universal")
    val noUniversal = PatchManifest.parse(manifest(apk("arm64-v8a", "apk/a.apk")), 1L shl 28)
    try { noUniversal.chooseApk(listOf("x86")); error("should not pick") } catch (_: IllegalArgumentException) { }

    rejects(manifest(apk("arm64-v8a", "../evil.apk")), "Unsafe package path")
    rejects(manifest(apk("arm64-v8a", "/abs.apk")), "Unsafe package path")
    rejects(manifest(apk("arm64-v8a", "a\\b.apk")), "Unsafe package path")
    rejects(manifest(apk("arm64-v8a", "apk/a.txt")), "Unsafe package path")
    rejects(manifest(apk("arm64-v8a", "apk/a.apk", sha = "xyz")), "Invalid checksum")
    rejects(manifest(apk("arm64-v8a", "apk/a.apk", size = 0)), "Invalid package size")
    rejects(manifest(apk("mips", "apk/a.apk")), "Unknown CPU")
    rejects(manifest(apk("arm64-v8a", "apk/a.apk"), apk("arm64-v8a", "apk/b.apk")), "Duplicate CPU")
    rejects(manifest(apk("arm64-v8a", "apk/a.apk"), apk("universal", "APK/A.apk")), "Duplicate package path")
    rejects(manifest(apk("arm64-v8a", "apk/a.apk")).replace("FORGE-Receiver", "Other"), "not for FORGE Receiver")
    rejects(manifest(apk("arm64-v8a", "apk/a.apk")).replace("\"schema\":1", "\"schema\":2"), "Unsupported patch format")
    println("PatchManifest smoke test passed")
}
