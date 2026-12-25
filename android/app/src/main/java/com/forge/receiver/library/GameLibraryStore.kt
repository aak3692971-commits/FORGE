package com.forge.receiver.library

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** One review/score line sent by the PC (Steam, Metacritic, ...). */
data class GameRating(
    val source: String,
    val kind: String? = null,
    val score: Double? = null,
    val outOf: Double? = null,
    val count: Long? = null,
    val display: String? = null,
    val label: String? = null
) {
    /** Short text for a details screen, e.g. "Steam: 90/100 (1,234 reviews)". */
    fun text(): String {
        val value = display?.takeIf { it.isNotBlank() }
            ?: if (score != null) {
                val s = if (score % 1.0 == 0.0) score.toLong().toString() else "%.1f".format(score)
                if (outOf != null && outOf > 0) "$s/${if (outOf % 1.0 == 0.0) outOf.toLong().toString() else outOf.toString()}" else s
            } else label.orEmpty()
        val reviews = if (count != null && count > 0) " (%,d reviews)".format(count) else ""
        return "$source: $value$reviews".trim()
    }

    fun toJson(): JSONObject = JSONObject().put("source", source).apply {
        kind?.let { put("kind", it) }; score?.let { put("score", it) }; outOf?.let { put("outOf", it) }
        count?.let { put("count", it) }; display?.let { put("display", it) }; label?.let { put("label", it) }
    }

    companion object {
        fun fromJson(o: JSONObject): GameRating? {
            val source = o.optString("source").trim().take(40)
            if (source.isEmpty()) return null
            return GameRating(
                source = source,
                kind = o.optString("kind").takeIf { it.isNotBlank() },
                score = if (o.has("score")) o.optDouble("score").takeIf { it.isFinite() } else null,
                outOf = if (o.has("outOf")) o.optDouble("outOf").takeIf { it.isFinite() } else null,
                count = if (o.has("count")) o.optLong("count", -1L).takeIf { it >= 0 } else null,
                display = o.optString("display").takeIf { it.isNotBlank() }?.take(40),
                label = o.optString("label").takeIf { it.isNotBlank() }?.take(40)
            )
        }
    }
}

/** A game advertised by the paired PC. Only metadata travels; the game itself runs on the PC. */
data class GameEntry(
    val id: String,
    val title: String,
    val pinned: Boolean,
    val isDlc: Boolean = false,
    val hasCover: Boolean = false,
    val summary: String? = null,
    val genres: List<String> = emptyList(),
    val developer: String? = null,
    val releaseYear: Int? = null,
    val rating: Double? = null,
    val ratings: List<GameRating> = emptyList()
) {
    fun toJson(): JSONObject = JSONObject().put("id", id).put("title", title).put("pinned", pinned)
        .put("isDlc", isDlc).put("hasCover", hasCover).apply {
            summary?.let { put("summary", it) }
            if (genres.isNotEmpty()) put("genres", JSONArray(genres))
            developer?.let { put("developer", it) }
            releaseYear?.let { put("releaseYear", it) }
            rating?.let { put("rating", it) }
            if (ratings.isNotEmpty()) put("ratings", JSONArray(ratings.map { it.toJson() }))
        }

    companion object {
        fun fromJson(o: JSONObject): GameEntry? {
            val title = o.optString("title").trim().take(64)
            val id = o.optString("id").take(64)
            if (title.isEmpty()) return null
            val genres = o.optJSONArray("genres")?.let { a -> (0 until minOf(a.length(), 6)).map { a.optString(it).take(40) }.filter { it.isNotBlank() } } ?: emptyList()
            val ratings = o.optJSONArray("ratings")?.let { a -> (0 until minOf(a.length(), 8)).mapNotNull { a.optJSONObject(it)?.let { r -> GameRating.fromJson(r) } } } ?: emptyList()
            return GameEntry(
                id = id,
                title = title,
                pinned = o.optBoolean("pinned", false),
                isDlc = o.optBoolean("isDlc", false),
                hasCover = o.optBoolean("hasCover", false),
                summary = o.optString("summary").takeIf { it.isNotBlank() }?.take(4000),
                genres = genres,
                developer = o.optString("developer").takeIf { it.isNotBlank() }?.take(100),
                releaseYear = if (o.has("releaseYear")) o.optInt("releaseYear", 0).takeIf { it in 1970..2100 } else null,
                rating = if (o.has("rating")) o.optDouble("rating").takeIf { it.isFinite() } else null,
                ratings = ratings
            )
        }
    }
}

/** Remembers the last library the PC sent so the Library tab is populated before reconnecting. */
object GameLibraryStore {
    private const val PREFS = "forge_library"

    fun save(ctx: Context, games: List<GameEntry>) {
        val arr = JSONArray()
        games.forEach { arr.put(it.toJson()) }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("games", arr.toString()).apply()
    }

    fun load(ctx: Context): List<GameEntry> {
        val raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("games", null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.let { g -> GameEntry.fromJson(g) } }
        } catch (_: Exception) { emptyList() }
    }

    fun clear(ctx: Context) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
        GameCoverStore.clear(ctx)
        GameDetailsStore.clear(ctx)
    }
}

/** Small poster images the PC sends on request, cached in app-private storage. */
object GameCoverStore {
    private val ID = Regex("^game_[a-f0-9]{24}$")
    private const val MAX_BYTES = 1_000_000

    private fun dir(ctx: Context) = File(ctx.filesDir, "covers").apply { mkdirs() }

    fun file(ctx: Context, gameId: String): File? = if (ID.matches(gameId)) File(dir(ctx), "$gameId.img") else null

    fun has(ctx: Context, gameId: String): Boolean = file(ctx, gameId)?.let { it.isFile && it.length() > 0 } == true

    fun save(ctx: Context, gameId: String, bytes: ByteArray): Boolean {
        val target = file(ctx, gameId) ?: return false
        if (bytes.isEmpty() || bytes.size > MAX_BYTES) return false
        return try { target.writeBytes(bytes); true } catch (_: Exception) { false }
    }

    fun clear(ctx: Context) { File(ctx.filesDir, "covers").deleteRecursively() }
}
