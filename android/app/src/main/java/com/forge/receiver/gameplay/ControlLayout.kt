package com.forge.receiver.gameplay

import org.json.JSONArray
import org.json.JSONObject

/** One on-screen control. Positions and sizes are fractions of the screen (0..1). */
data class ControlLayoutItem(val id:String,val type:String,val action:String,val label:String,val x:Float,val y:Float,val width:Float,val height:Float,val opacity:Float,val z:Int)
data class ControlLayout(val id:String,val name:String,val genre:String,val version:Int,val controls:List<ControlLayoutItem>)

/**
 * Every control a layout can hold, with its default place. Sticks send `<action>X` / `<action>Y` axes
 * (LeftStickX ...); every other control sends the gamepad button named by `action`.
 * Keep in step with CONTROL_CATALOG in packages/shared/src/control-layout.ts (a host test compares them).
 */
object ControlCatalog {
    val all: List<ControlLayoutItem> = listOf(
        ControlLayoutItem("lstick","stick","LeftStick","L",.05f,.50f,.13f,.32f,.78f,1),
        ControlLayoutItem("dpad","dpad","move","D-PAD",.20f,.54f,.13f,.30f,.78f,1),
        ControlLayoutItem("rstick","stick","RightStick","R",.60f,.60f,.12f,.32f,.78f,1),
        ControlLayoutItem("a","button","A","A",.82f,.66f,.07f,.10f,.82f,1),
        ControlLayoutItem("b","button","B","B",.73f,.76f,.07f,.10f,.82f,1),
        ControlLayoutItem("x","button","X","X",.73f,.56f,.07f,.10f,.82f,1),
        ControlLayoutItem("y","button","Y","Y",.82f,.46f,.07f,.10f,.82f,1),
        ControlLayoutItem("l2","trigger","L2","L2",.06f,.02f,.14f,.09f,.70f,1),
        ControlLayoutItem("l1","trigger","L1","L1",.06f,.12f,.14f,.09f,.70f,1),
        ControlLayoutItem("r2","trigger","R2","R2",.70f,.02f,.14f,.09f,.70f,1),
        ControlLayoutItem("r1","trigger","R1","R1",.70f,.12f,.14f,.09f,.70f,1),
        ControlLayoutItem("l3","button","L3","L3",.05f,.38f,.08f,.09f,.60f,1),
        ControlLayoutItem("r3","button","R3","R3",.56f,.48f,.08f,.09f,.60f,1),
        ControlLayoutItem("select","button","Select","SELECT",.38f,.04f,.10f,.08f,.70f,1),
        ControlLayoutItem("start","button","Start","START",.52f,.04f,.10f,.08f,.70f,1)
    )
}

/** Which face-button names the on-screen controller shows. The PC always receives the same Xbox-style button codes. */
enum class PadStyle {
    XBOX, PS;

    fun labelFor(c: ControlLayoutItem): String {
        if (this == XBOX) return c.label
        return when (c.action) {
            "A" -> "\u2715"
            "B" -> "\u25CB"
            "X" -> "\u25A1"
            "Y" -> "\u25B3"
            "Select" -> "SHARE"
            "Start" -> "OPTIONS"
            else -> c.label
        }
    }
}

object DefaultLayouts {
    fun action() = ControlLayout("layout_action","Action Default","action",1,ControlCatalog.all)
}

/** Pure layout editing rules (no Android views), so every change stays inside the screen and inside the limits. */
object ControlLayoutOps {
    const val MAX_CONTROLS = 24
    const val MIN_WIDTH = 0.05f
    const val MIN_HEIGHT = 0.08f
    const val MAX_SIZE = 0.5f
    const val MIN_OPACITY = 0.2f

    private val ID = Regex("^[A-Za-z0-9_-]{1,32}$")
    private val ACTION = Regex("^[A-Za-z0-9_.:-]{1,48}$")
    private val TYPES = setOf("button", "dpad", "stick", "trigger", "touchpad")
    private val GENRES = setOf("custom", "action", "racing", "shooter", "sports", "rpg")

    private fun finite(v: Float) = !v.isNaN() && !v.isInfinite()

    fun isValid(layout: ControlLayout): Boolean {
        if (!ID.matches(layout.id) || layout.name.isEmpty() || layout.name.length > 48) return false
        if (layout.genre !in GENRES || layout.version != 1 || layout.controls.size > MAX_CONTROLS) return false
        val seen = HashSet<String>()
        for (c in layout.controls) {
            if (!ID.matches(c.id) || !seen.add(c.id) || c.type !in TYPES || !ACTION.matches(c.action) || c.label.length > 12) return false
            if (!finite(c.x) || !finite(c.y) || !finite(c.width) || !finite(c.height) || !finite(c.opacity)) return false
            if (c.x < 0f || c.y < 0f || c.width <= 0f || c.height <= 0f || c.width > 1f || c.height > 1f) return false
            if (c.x + c.width > 1.0001f || c.y + c.height > 1.0001f || c.opacity < 0f || c.opacity > 1f || c.z < 0 || c.z > 99) return false
        }
        return true
    }

    private fun update(layout: ControlLayout, id: String, change: (ControlLayoutItem) -> ControlLayoutItem): ControlLayout =
        layout.copy(controls = layout.controls.map { if (it.id == id) change(it) else it })

    /** Put the control's top-left corner at (x, y), kept fully on screen. */
    fun moveTo(layout: ControlLayout, id: String, x: Float, y: Float): ControlLayout = update(layout, id) {
        it.copy(x = x.coerceIn(0f, 1f - it.width), y = y.coerceIn(0f, 1f - it.height))
    }

    /** Resize from the top-left corner; the size is limited by the minimums, MAX_SIZE and the screen edge. */
    fun resizeTo(layout: ControlLayout, id: String, width: Float, height: Float): ControlLayout = update(layout, id) {
        it.copy(
            width = width.coerceIn(MIN_WIDTH, minOf(MAX_SIZE, 1f - it.x)),
            height = height.coerceIn(MIN_HEIGHT, minOf(MAX_SIZE, 1f - it.y))
        )
    }

    /** Grow or shrink about the control's centre by a factor, staying on screen. */
    fun scaleBy(layout: ControlLayout, id: String, factor: Float): ControlLayout = update(layout, id) {
        val w = (it.width * factor).coerceIn(MIN_WIDTH, MAX_SIZE)
        val h = (it.height * factor).coerceIn(MIN_HEIGHT, MAX_SIZE)
        val cx = it.x + it.width / 2f
        val cy = it.y + it.height / 2f
        it.copy(width = w, height = h, x = (cx - w / 2f).coerceIn(0f, 1f - w), y = (cy - h / 2f).coerceIn(0f, 1f - h))
    }

    fun setOpacity(layout: ControlLayout, id: String, opacity: Float): ControlLayout =
        update(layout, id) { it.copy(opacity = opacity.coerceIn(MIN_OPACITY, 1f)) }

    fun remove(layout: ControlLayout, id: String): ControlLayout =
        layout.copy(controls = layout.controls.filterNot { it.id == id })

    /** Catalog controls that are not in the layout right now. */
    fun missing(layout: ControlLayout): List<ControlLayoutItem> {
        val have = layout.controls.map { it.id }.toSet()
        return ControlCatalog.all.filter { it.id !in have }
    }

    /** Add a catalog control back at its default place. Returns null if it is unknown, already there, or the layout is full. */
    fun add(layout: ControlLayout, id: String): ControlLayout? {
        val item = ControlCatalog.all.firstOrNull { it.id == id } ?: return null
        if (layout.controls.any { it.id == id } || layout.controls.size >= MAX_CONTROLS) return null
        return layout.copy(controls = layout.controls + item)
    }

    fun toJson(layout: ControlLayout): String {
        val controls = JSONArray()
        layout.controls.forEach { c ->
            controls.put(JSONObject()
                .put("id", c.id).put("type", c.type).put("action", c.action).put("label", c.label)
                .put("x", c.x.toDouble()).put("y", c.y.toDouble())
                .put("width", c.width.toDouble()).put("height", c.height.toDouble())
                .put("opacity", c.opacity.toDouble()).put("z", c.z))
        }
        return JSONObject().put("id", layout.id).put("name", layout.name).put("genre", layout.genre)
            .put("version", layout.version).put("controls", controls).toString()
    }

    /** Parse a saved layout; anything malformed or out of bounds returns null so the caller falls back to the default. */
    fun fromJson(raw: String?): ControlLayout? {
        if (raw.isNullOrBlank() || raw.length > 64 * 1024) return null
        return try {
            val obj = JSONObject(raw)
            val arr = obj.getJSONArray("controls")
            if (arr.length() > MAX_CONTROLS) return null
            val items = ArrayList<ControlLayoutItem>()
            for (i in 0 until arr.length()) {
                val c = arr.getJSONObject(i)
                items.add(ControlLayoutItem(
                    c.getString("id"), c.getString("type"), c.getString("action"), c.getString("label"),
                    c.getDouble("x").toFloat(), c.getDouble("y").toFloat(),
                    c.getDouble("width").toFloat(), c.getDouble("height").toFloat(),
                    c.getDouble("opacity").toFloat(), c.getInt("z")
                ))
            }
            val layout = ControlLayout(obj.getString("id"), obj.getString("name"), obj.getString("genre"), obj.getInt("version"), items)
            if (isValid(layout)) layout else null
        } catch (_: Exception) {
            null
        }
    }
}
