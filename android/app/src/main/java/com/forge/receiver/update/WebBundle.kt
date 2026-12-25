package com.forge.receiver.update

import android.content.Context
import android.net.Uri
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/** Installs screen updates from a zip. The APK's own copy is always the last fallback. */
class WebBundle(private val context: Context) {
    private val prefs = context.getSharedPreferences("web_bundle", Context.MODE_PRIVATE)
    private val root = File(context.filesDir, "web").apply { mkdirs() }

    init { cleanup() }

    /** Delete every update folder that is not in use: only the current one, plus the previous one while an update is unconfirmed. */
    private fun cleanup() {
        val keep = HashSet<String>()
        current().takeIf { it.isNotEmpty() }?.let { keep.add(it) }
        if (prefs.getBoolean("pending", false)) prefs.getString("previous", "")?.takeIf { it.isNotEmpty() }?.let { keep.add(it) }
        root.listFiles()?.forEach { if (it.name !in keep) it.deleteRecursively() }
    }

    private fun current(): String = prefs.getString("current", "").orEmpty()
    fun version(): String = current().substringBefore('-').ifEmpty { "built-in" }

    fun open(path: String): InputStream? = try {
        if (path.isEmpty() || path.split('/').any { it == ".." }) null
        else if (current().isEmpty()) context.assets.open("web/$path")
        else File(File(root, current()), path).inputStream()
    } catch (_: java.io.IOException) { null }

    fun install(uri: Uri) {
        val dir = File(root, "new").apply { deleteRecursively(); mkdirs() }
        var saved = false
        try {
            var total = 0L
            val source = requireNotNull(context.contentResolver.openInputStream(uri)) { "Cannot read that file" }
            ZipInputStream(source).use { zip ->
                val seenEntries = HashSet<String>()
                var entryCount = 0
                while (true) {
                    val entry = zip.nextEntry ?: break
                    entryCount++
                    require(entryCount <= MAX_ENTRIES) { "Update contains too many files" }
                    val name = entry.name.removeSuffix("/")
                    require(name.isNotBlank() && !name.startsWith('/') && !name.startsWith('\\') &&
                        !name.contains('\\') && name.split('/').none { it.isEmpty() || it == "." || it == ".." }) {
                        "Unsafe path in zip"
                    }
                    require(seenEntries.add(name)) { "Duplicate entry in zip: $name" }
                    if (entry.isDirectory) continue
                    val out = File(dir, name)
                    require(out.canonicalPath.startsWith(dir.canonicalPath + File.separator)) { "Unsafe path in zip" }
                    out.parentFile?.mkdirs()
                    out.outputStream().use { sink ->
                        val buffer = ByteArray(16_384)
                        while (true) {
                            val read = zip.read(buffer)
                            if (read < 0) break
                            total += read
                            require(total <= MAX_UNCOMPRESSED_BYTES) { "Zip is too large" }
                            sink.write(buffer, 0, read)
                        }
                    }
                }
            }
            val manifestFile = File(dir, "manifest.json")
            require(manifestFile.isFile) { "Not a FORGE screen update (no manifest.json)" }
            require(manifestFile.length() <= MAX_MANIFEST_BYTES) { "Update manifest is too large" }
            val manifest = JSONObject(manifestFile.readText())
            require(manifest.optInt("schema", -1) == 1) { "Unsupported update manifest" }
            require(manifest.getInt("version") > 0) { "Invalid update version" }
            require(manifest.getInt("minShell") in 1..SHELL_VERSION) { "This update needs a newer APK or has an invalid shell version" }
            val files = manifest.getJSONObject("files")
            require(files.length() in 1..MAX_FILES) { "Invalid number of files in update" }
            require(files.has("index.html")) { "Update has no index.html" }
            // Only files named in the update list are used. Every listed file must exist and match its fingerprint.
            val listed = HashSet<String>()
            files.keys().forEach { name ->
                require(name.isNotBlank() && !name.startsWith('/') && !name.contains('\\') &&
                    name.split('/').none { it.isEmpty() || it == "." || it == ".." }) { "Unsafe path in update list: $name" }
                val file = File(dir, name)
                require(file.canonicalPath.startsWith(dir.canonicalPath + File.separator)) { "Unsafe path in update list: $name" }
                require(file.isFile) { "Listed file is missing: $name" }
                val expectedHash = files.getString(name)
                require(expectedHash.matches(Regex("[0-9a-fA-F]{64}"))) { "Invalid file hash: $name" }
                val hash = MessageDigest.getInstance("SHA-256").digest(file.readBytes())
                require(hash.joinToString("") { "%02x".format(it) }.equals(expectedHash, ignoreCase = true)) { "Damaged file: $name" }
                listed.add(file.canonicalPath)
            }
            // Anything in the zip that is not on the list is deleted, so it can never be served.
            val manifestPath = manifestFile.canonicalPath
            dir.walkBottomUp().forEach { f ->
                if (f == dir) return@forEach
                if (f.isFile && f.canonicalPath != manifestPath && f.canonicalPath !in listed) {
                    f.delete()
                } else if (f.isDirectory && f.listFiles().isNullOrEmpty()) {
                    f.delete()
                }
            }
            val id = "${manifest.getInt("version")}-${System.currentTimeMillis()}"
            require(dir.renameTo(File(root, id))) { "Could not save the update" }
            saved = true
            prefs.edit().putString("previous", current()).putString("current", id).putBoolean("pending", true).commit()
        } finally {
            if (!saved) dir.deleteRecursively() // a rejected update leaves nothing behind
            cleanup()
        }
    }

    fun confirm() { prefs.edit().putBoolean("pending", false).commit(); cleanup() }

    fun rollbackIfPending(): Boolean {
        if (!prefs.getBoolean("pending", false)) return false
        prefs.edit().putString("current", prefs.getString("previous", "")).putBoolean("pending", false).commit()
        cleanup() // removes the update that failed
        return true
    }

    fun reset() { prefs.edit().clear().commit(); cleanup() }

    private companion object {
        const val SHELL_VERSION = 3
        const val MAX_ENTRIES = 2_000
        const val MAX_FILES = 1_000
        const val MAX_UNCOMPRESSED_BYTES = 50_000_000L
        const val MAX_MANIFEST_BYTES = 1_000_000L
    }
}
