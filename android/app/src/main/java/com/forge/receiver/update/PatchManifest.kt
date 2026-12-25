package com.forge.receiver.update

import org.json.JSONObject

/** One APK inside a patch zip. `abi` is a CPU family or "universal". */
data class PatchApk(val abi: String, val path: String, val sha256: String, val size: Long)

/**
 * forge-update.json inside a FORGE Receiver patch zip:
 * { "schema":1, "product":"FORGE-Receiver", "versionCode":11, "versionName":"0.0.2", "minVersionCode":10,
 *   "notes":"...", "apks":[{"abi":"arm64-v8a","path":"apk/forge-arm64-v8a.apk","sha256":"<64 hex>","size":123}, ...] }
 * Pure parsing/validation only (no Android types) so it can be unit tested on a plain JVM.
 */
data class PatchManifest(
    val versionCode: Long,
    val versionName: String,
    val minVersionCode: Long,
    val notes: String,
    val apks: List<PatchApk>
) {
    companion object {
        const val FILE_NAME = "forge-update.json"
        const val PRODUCT = "FORGE-Receiver"
        const val MAX_MANIFEST_BYTES = 64 * 1024
        private val HEX64 = Regex("^[a-f0-9]{64}$")
        private val KNOWN_ABIS = setOf("arm64-v8a", "armeabi-v7a", "x86_64", "x86", "universal")

        fun safeEntryName(name: String): Boolean =
            name.isNotEmpty() && name.length <= 200 && !name.startsWith("/") && !name.contains('\\') &&
                !name.contains('\u0000') && name.split('/').none { it.isEmpty() || it == "." || it == ".." }

        fun parse(text: String, maxApkBytes: Long): PatchManifest {
            val json = try { JSONObject(text) } catch (_: Exception) { throw IllegalArgumentException("forge-update.json is not valid JSON") }
            require(json.optInt("schema", -1) == 1) { "Unsupported patch format" }
            require(json.optString("product") == PRODUCT) { "This patch is not for FORGE Receiver" }
            val code = json.optLong("versionCode", -1)
            require(code > 0) { "The patch has no valid version" }
            val min = json.optLong("minVersionCode", 0)
            val list = json.optJSONArray("apks") ?: throw IllegalArgumentException("The patch lists no packages")
            require(list.length() in 1..8) { "The patch lists an invalid number of packages" }
            val seenPaths = HashSet<String>(); val seenAbis = HashSet<String>()
            val apks = (0 until list.length()).map { i ->
                val o = list.optJSONObject(i) ?: throw IllegalArgumentException("A package entry is invalid")
                val abi = o.optString("abi"); val path = o.optString("path"); val sha = o.optString("sha256").lowercase(); val size = o.optLong("size", -1)
                require(abi in KNOWN_ABIS) { "Unknown CPU type in patch: $abi" }
                require(safeEntryName(path) && path.endsWith(".apk")) { "Unsafe package path in patch" }
                require(HEX64.matches(sha)) { "Invalid checksum in patch" }
                require(size in 1..maxApkBytes) { "Invalid package size in patch" }
                require(seenPaths.add(path.lowercase())) { "Duplicate package path in patch" }
                require(seenAbis.add(abi)) { "Duplicate CPU type in patch" }
                PatchApk(abi, path, sha, size)
            }
            return PatchManifest(code, json.optString("versionName", code.toString()).take(60), min, json.optString("notes", "").take(600), apks)
        }
    }

    /** Best package for this phone: first supported ABI in preference order, else the universal build. */
    fun chooseApk(supportedAbis: List<String>): PatchApk =
        supportedAbis.firstNotNullOfOrNull { abi -> apks.firstOrNull { it.abi == abi } }
            ?: apks.firstOrNull { it.abi == "universal" }
            ?: throw IllegalArgumentException("This patch has no build for your phone (${supportedAbis.joinToString().ifEmpty { "unknown CPU" }}). It contains: ${apks.joinToString { it.abi }}")
}
