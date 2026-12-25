package com.forge.receiver.update

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.zip.ZipFile

/** A verified package waiting for the user's go-ahead. `fromPatch` is true when it came out of a patch zip. */
data class PreparedUpdate(val apk: File, val versionName: String, val versionCode: Long, val notes: String, val fromPatch: Boolean)

/** A newer build announced by the update feed. */
data class UpdateInfo(val versionCode: Long, val versionName: String, val apkUrl: String, val sha256: String, val notes: String)

/**
 * In-app updater. The feed is a small JSON document served over HTTPS:
 * { "versionCode": 9, "versionName": "0.0.9", "apkUrl": "https://.../forge.apk", "sha256": "<64 hex>", "notes": "..." }
 * A package is installed only after its SHA-256 matches AND its signing certificate equals the installed app's.
 */
object UpdateManager {
    private const val PREFS = "forge_update"
    private const val MAX_APK_BYTES = 200L * 1024 * 1024
    private const val MAX_ZIP_BYTES = 600L * 1024 * 1024
    private val HEX64 = Regex("^[a-f0-9]{64}$")
    /** Said when a zip is neither an app patch nor an APK (the caller then tries it as a screen bundle). */
    const val NOT_AN_APP_PACKAGE = "That file is not a FORGE patch or update package"

    fun feedUrl(context: Context): String = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("feed", "") ?: ""

    fun saveFeedUrl(context: Context, url: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("feed", url.trim()).apply()
    }

    fun requireHttps(url: String): URL {
        val parsed = try { URL(url.trim()) } catch (_: Exception) { throw IllegalArgumentException("Enter a valid update address") }
        require(parsed.protocol == "https") { "Updates must use an https:// address" }
        return parsed
    }

    private fun versionCodeOf(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()

    /** Blocking; call off the UI thread. Returns null when already up to date. */
    fun check(context: Context, feed: String): UpdateInfo? {
        val conn = open(requireHttps(feed))
        try {
            val body = conn.inputStream.use { readLimited(it, 64 * 1024) }
            val json = JSONObject(String(body, Charsets.UTF_8))
            val info = UpdateInfo(
                json.getLong("versionCode"),
                json.optString("versionName", json.getLong("versionCode").toString()),
                json.getString("apkUrl"),
                json.getString("sha256").lowercase(),
                json.optString("notes", "").take(600)
            )
            require(HEX64.matches(info.sha256)) { "The update feed has an invalid checksum" }
            requireHttps(info.apkUrl)
            val current = versionCodeOf(context.packageManager.getPackageInfo(context.packageName, 0))
            return if (info.versionCode > current) info else null
        } finally { conn.disconnect() }
    }

    private fun freshCacheDir(context: Context): File =
        File(context.cacheDir, "updates").apply { mkdirs(); listFiles()?.forEach { it.delete() } }

    /** Blocking download with progress (0..100), checksum and signature verification. */
    fun download(context: Context, info: UpdateInfo, onProgress: (Int) -> Unit): File {
        val out = File(freshCacheDir(context), "forge-${info.versionCode}.apk")
        val conn = open(requireHttps(info.apkUrl))
        try {
            val total = conn.contentLengthLong
            require(total <= MAX_APK_BYTES) { "The update is unexpectedly large" }
            val digest = MessageDigest.getInstance("SHA-256")
            var read = 0L
            conn.inputStream.use { input ->
                out.outputStream().use { sink ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        read += n
                        require(read <= MAX_APK_BYTES) { "The update is unexpectedly large" }
                        digest.update(buffer, 0, n); sink.write(buffer, 0, n)
                        if (total > 0) onProgress((read * 100 / total).toInt())
                    }
                }
            }
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            if (actual != info.sha256) { out.delete(); throw SecurityException("Checksum mismatch. The download was discarded.") }
            verifyPackage(context, out)
            return out
        } catch (e: Exception) { out.delete(); throw e } finally { conn.disconnect() }
    }

    /**
     * Accepts what the user picked: a FORGE patch zip (forge-update.json + APKs) or a bare APK.
     * Everything is verified here (zip limits, checksum, package name, signing certificate, version) before anything is
     * offered for install. Blocking; call off the UI thread.
     */
    fun prepareFromFile(context: Context, uri: Uri, onProgress: (String) -> Unit): PreparedUpdate {
        val dir = freshCacheDir(context)
        val picked = File(dir, "picked.bin")
        try {
            onProgress("Reading the file…")
            copyLimited(context, uri, picked, MAX_ZIP_BYTES)
            val zip = try { ZipFile(picked) } catch (_: Exception) { throw SecurityException("That file is not a valid zip or APK") }
            return zip.use { z ->
                val manifestEntry = z.getEntry(PatchManifest.FILE_NAME)
                if (manifestEntry != null) fromPatchZip(context, z, manifestEntry, dir, onProgress)
                else {
                    // Not a patch zip. A plain APK has AndroidManifest.xml at its root.
                    if (z.getEntry("AndroidManifest.xml") == null) throw SecurityException(NOT_AN_APP_PACKAGE)
                    loneApk(context, picked, dir)
                }
            }
        } finally { picked.delete() }
    }

    private fun loneApk(context: Context, picked: File, dir: File): PreparedUpdate {
        val apk = File(dir, "forge-local.apk")
        picked.copyTo(apk, overwrite = true)
        try { verifyPackage(context, apk) } catch (e: Exception) { apk.delete(); throw e }
        val info = context.packageManager.getPackageArchiveInfo(apk.absolutePath, 0)!!
        return PreparedUpdate(apk, info.versionName ?: versionCodeOf(info).toString(), versionCodeOf(info), "", false)
    }

    private fun fromPatchZip(context: Context, z: ZipFile, manifestEntry: java.util.zip.ZipEntry, dir: File, onProgress: (String) -> Unit): PreparedUpdate {
        require(manifestEntry.size in 1..PatchManifest.MAX_MANIFEST_BYTES.toLong()) { "The patch manifest has an invalid size" }
        val text = z.getInputStream(manifestEntry).use { String(readLimited(it, PatchManifest.MAX_MANIFEST_BYTES), Charsets.UTF_8) }
        val manifest = try { PatchManifest.parse(text, MAX_APK_BYTES) } catch (e: IllegalArgumentException) { throw SecurityException(e.message ?: "Invalid patch") }
        val installed = versionCodeOf(context.packageManager.getPackageInfo(context.packageName, 0))
        if (manifest.versionCode <= installed) throw SecurityException("This patch (${manifest.versionName}) is not newer than the installed version")
        if (manifest.minVersionCode > installed) throw SecurityException("Install an earlier update first; this patch needs version code ${manifest.minVersionCode} or newer")
        // Every file in the zip must be declared; nothing hidden rides along.
        val declared = manifest.apks.map { it.path }.toSet() + PatchManifest.FILE_NAME
        val entries = z.entries()
        var count = 0
        while (entries.hasMoreElements()) {
            val e = entries.nextElement()
            if (++count > 64) throw SecurityException("The patch contains too many files")
            if (e.isDirectory) continue
            if (!PatchManifest.safeEntryName(e.name) || e.name !in declared) throw SecurityException("The patch contains an undeclared file: ${e.name.take(60)}")
        }
        val chosen = manifest.chooseApk(Build.SUPPORTED_ABIS.toList())
        val entry = z.getEntry(chosen.path) ?: throw SecurityException("The patch is missing ${chosen.path}")
        onProgress("Checking ${chosen.abi} package…")
        val out = File(dir, "forge-${manifest.versionCode}.apk")
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            var total = 0L
            z.getInputStream(entry).use { input ->
                out.outputStream().use { sink ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        total += n
                        if (total > chosen.size) throw SecurityException("The package is larger than the patch says")
                        digest.update(buffer, 0, n); sink.write(buffer, 0, n)
                    }
                }
            }
            if (total != chosen.size) throw SecurityException("The package is smaller than the patch says")
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            if (actual != chosen.sha256) throw SecurityException("Checksum mismatch. The patch is damaged or has been tampered with.")
            verifyPackage(context, out)
            val archive = context.packageManager.getPackageArchiveInfo(out.absolutePath, 0)!!
            if (versionCodeOf(archive) != manifest.versionCode) throw SecurityException("The package version does not match the patch manifest")
        } catch (e: Exception) { out.delete(); throw e }
        return PreparedUpdate(out, manifest.versionName, manifest.versionCode, manifest.notes, true)
    }

    private fun copyLimited(context: Context, uri: Uri, out: File, limit: Long) {
        var total = 0L
        context.contentResolver.openInputStream(uri)?.use { input ->
            out.outputStream().use { sink ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    total += n
                    require(total <= limit) { "That file is too large to be a FORGE update" }
                    sink.write(buffer, 0, n)
                }
            }
        } ?: throw IllegalStateException("Could not open the selected file")
    }

    private fun verifyPackage(context: Context, apk: File) {
        val pm = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
        val candidate = pm.getPackageArchiveInfo(apk.absolutePath, flags)
        if (candidate == null || candidate.packageName != context.packageName) {
            apk.delete(); throw SecurityException("That file is not a FORGE Receiver package")
        }
        val installed = pm.getPackageInfo(context.packageName, flags)
        val a = signers(candidate)
        if (a.isEmpty() || a != signers(installed)) { apk.delete(); throw SecurityException("The update is signed by a different key and was rejected") }
        if (versionCodeOf(candidate) <= versionCodeOf(installed)) { apk.delete(); throw SecurityException("That package is not newer than the installed version") }
    }

    private fun signers(info: PackageInfo): Set<String> {
        val sigs = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else @Suppress("DEPRECATION") info.signatures
        return sigs?.map { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString("") { b -> "%02x".format(b) } }?.toSet() ?: emptySet()
    }

    fun canInstall(context: Context): Boolean = context.packageManager.canRequestPackageInstalls()

    fun openInstallPermission(activity: Activity) {
        activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
    }

    /** Hands the verified APK to the system installer; the user confirms the update. */
    fun install(activity: Activity, apk: File, onResult: (String) -> Unit) {
        val installer = activity.packageManager.packageInstaller
        val sessionId = installer.createSession(PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL))
        val action = "${activity.packageName}.INSTALL_RESULT.$sessionId"
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -1)) {
                    PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                        @Suppress("DEPRECATION")
                        val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                        if (confirm != null) activity.startActivity(confirm)
                    }
                    PackageInstaller.STATUS_SUCCESS -> { onResult("Update installed."); runCatching { activity.unregisterReceiver(this) } }
                    else -> {
                        onResult(intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "The update was not installed.")
                        runCatching { activity.unregisterReceiver(this) }
                    }
                }
            }
        }
        if (Build.VERSION.SDK_INT >= 33) activity.registerReceiver(receiver, IntentFilter(action), Context.RECEIVER_NOT_EXPORTED)
        else activity.registerReceiver(receiver, IntentFilter(action))
        installer.openSession(sessionId).use { session ->
            apk.inputStream().use { input -> session.openWrite("forge.apk", 0, apk.length()).use { os -> input.copyTo(os); session.fsync(os) } }
            val pending = PendingIntent.getBroadcast(
                activity, sessionId, Intent(action).setPackage(activity.packageName),
                PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            session.commit(pending.intentSender)
        }
    }

    private fun open(url: URL): HttpURLConnection = (url.openConnection() as HttpURLConnection).apply {
        connectTimeout = 10_000; readTimeout = 20_000; instanceFollowRedirects = true
        setRequestProperty("User-Agent", "FORGE-Receiver")
    }

    private fun readLimited(input: InputStream, limit: Int): ByteArray {
        val buffer = ByteArrayOutputStream()
        val chunk = ByteArray(4096)
        while (true) {
            val n = input.read(chunk)
            if (n < 0) break
            buffer.write(chunk, 0, n)
            require(buffer.size() <= limit) { "The update feed is too large" }
        }
        return buffer.toByteArray()
    }
}
