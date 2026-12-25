package com.forge.receiver.library

import android.content.Context
import java.io.File

/**
 * Remembers game pages on the phone so a page opens instantly the second time.
 * Details (text) are kept as the JSON the PC sent; screenshots are kept as image files.
 * Everything lives in app-private storage and is keyed by the PC's game id.
 */
object GameDetailsStore {
    private val ID = Regex("^game_[a-f0-9]{24}$")
    private const val MAX_DETAILS_BYTES = 200_000
    private const val MAX_SHOT_BYTES = 1_000_000

    private fun root(ctx: Context) = File(ctx.filesDir, "details")

    private fun gameDir(ctx: Context, gameId: String): File? =
        if (ID.matches(gameId)) File(root(ctx), gameId) else null

    fun loadDetails(ctx: Context, gameId: String): String? {
        val file = gameDir(ctx, gameId)?.let { File(it, "details.json") } ?: return null
        return try { if (file.isFile) file.readText() else null } catch (_: Exception) { null }
    }

    fun saveDetails(ctx: Context, gameId: String, json: String): Boolean {
        val dir = gameDir(ctx, gameId) ?: return false
        if (json.length > MAX_DETAILS_BYTES) return false
        return try { dir.mkdirs(); File(dir, "details.json").writeText(json); true } catch (_: Exception) { false }
    }

    fun shotFile(ctx: Context, gameId: String, index: Int): File? =
        if (index in 1..12) gameDir(ctx, gameId)?.let { File(it, "shot_$index.img") } else null

    fun hasShot(ctx: Context, gameId: String, index: Int): Boolean =
        shotFile(ctx, gameId, index)?.let { it.isFile && it.length() > 0 } == true

    fun saveShot(ctx: Context, gameId: String, index: Int, bytes: ByteArray): Boolean {
        val target = shotFile(ctx, gameId, index) ?: return false
        if (bytes.isEmpty() || bytes.size > MAX_SHOT_BYTES) return false
        return try { target.parentFile?.mkdirs(); target.writeBytes(bytes); true } catch (_: Exception) { false }
    }

    fun clear(ctx: Context) { root(ctx).deleteRecursively() }

    /** Picture type from the first bytes, so the web page can show the image without guessing. */
    fun mimeOf(bytes: ByteArray): String = when {
        bytes.size > 3 && bytes[0] == 0x89.toByte() && bytes[1] == 'P'.code.toByte() -> "image/png"
        bytes.size > 12 && bytes[0] == 'R'.code.toByte() && bytes[8] == 'W'.code.toByte() && bytes[9] == 'E'.code.toByte() -> "image/webp"
        else -> "image/jpeg"
    }
}
