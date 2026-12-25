package com.forge.receiver.ui

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/** FORGE mobile design tokens and small view factories (no AppCompat dependency). */
object Palette {
    const val BG = 0xFF08090B.toInt()
    const val SURFACE = 0xFF14151A.toInt()
    const val SURFACE_HI = 0xFF1E2027.toInt()
    const val STROKE = 0xFF2A2D36.toInt()
    var EMBER = 0xFFFF873D.toInt()
    var EMBER_DARK = 0xFFE5532B.toInt()
    const val TEXT = 0xFFF4F0E8.toInt()
    const val MUTED = 0xFF9A9CA3.toInt()
    const val OK = 0xFF3DDC97.toInt()
    const val WARN = 0xFFFFC857.toInt()
    const val BAD = 0xFFFF5A5F.toInt()
}

/** User-selectable accent colour (PC app parity). Applied before any view is built. */
enum class Accent(val label: String, val main: Int, val dark: Int) {
    CRIMSON("Crimson", 0xFFFF4D5A.toInt(), 0xFFC81E3C.toInt()),
    EMBER("Ember", 0xFFFF873D.toInt(), 0xFFE5532B.toInt()),
    CYAN("Cyan", 0xFF3DD6F5.toInt(), 0xFF1B8FD8.toInt()),
    MINT("Mint", 0xFF3DDC97.toInt(), 0xFF139A68.toInt()),
    VIOLET("Violet", 0xFF9B8CFF.toInt(), 0xFF5B4BD6.toInt());

    companion object {
        private const val PREFS = "forge_ui"
        fun load(ctx: Context): Accent {
            val name = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("accent", CRIMSON.name)
            val chosen = entries.firstOrNull { it.name == name } ?: CRIMSON
            Palette.EMBER = chosen.main
            Palette.EMBER_DARK = chosen.dark
            return chosen
        }
        fun save(ctx: Context, accent: Accent) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("accent", accent.name).apply()
        }
    }
}

fun withAlpha(color: Int, alpha: Int): Int = (color and 0x00FFFFFF) or (alpha shl 24)

fun Context.dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

fun roundedBg(ctx: Context, fill: Int, radiusDp: Int, strokeColor: Int? = null): GradientDrawable =
    GradientDrawable().apply {
        setColor(fill)
        cornerRadius = ctx.dp(radiusDp).toFloat()
        if (strokeColor != null) setStroke(ctx.dp(1), strokeColor)
    }

fun label(ctx: Context, text: String, sizeSp: Float = 14f, color: Int = Palette.TEXT, bold: Boolean = false): TextView =
    TextView(ctx).apply {
        this.text = text
        textSize = sizeSp
        setTextColor(color)
        setLineSpacing(0f, 1.15f)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

fun card(ctx: Context, accent: Boolean = false): LinearLayout = LinearLayout(ctx).apply {
    orientation = LinearLayout.VERTICAL
    setPadding(ctx.dp(18), ctx.dp(16), ctx.dp(18), ctx.dp(16))
    background = roundedBg(ctx, if (accent) withAlpha(Palette.EMBER, 0x24) else Palette.SURFACE, 18, if (accent) withAlpha(Palette.EMBER, 0x88) else Palette.STROKE)
}

fun chip(ctx: Context, text: String, color: Int): TextView = TextView(ctx).apply {
    this.text = text.uppercase()
    textSize = 11f
    typeface = Typeface.DEFAULT_BOLD
    letterSpacing = 0.08f
    setTextColor(color)
    setPadding(ctx.dp(10), ctx.dp(4), ctx.dp(10), ctx.dp(4))
    background = roundedBg(ctx, (color and 0x00FFFFFF) or 0x22000000, 12, (color and 0x00FFFFFF) or 0x66000000)
}

fun styledButton(ctx: Context, text: String, primary: Boolean, onClick: () -> Unit): Button = Button(ctx).apply {
    this.text = text
    isAllCaps = false
    textSize = 15f
    typeface = Typeface.DEFAULT_BOLD
    minHeight = ctx.dp(52)
    minimumHeight = ctx.dp(52)
    stateListAnimator = null
    val base = if (primary) roundedBg(ctx, Palette.EMBER, 14) else roundedBg(ctx, Palette.SURFACE_HI, 14, Palette.STROKE)
    background = RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), base, null)
    setTextColor(if (primary) 0xFF140806.toInt() else Palette.TEXT)
    setOnClickListener { onClick() }
    gravity = Gravity.CENTER
}

fun setButtonEnabled(button: Button, enabled: Boolean) {
    button.isEnabled = enabled
    button.alpha = if (enabled) 1f else 0.45f
}

fun spacer(ctx: Context, heightDp: Int): View = View(ctx).apply {
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ctx.dp(heightDp))
}

fun lp(topDp: Int = 0, ctx: Context, height: Int = ViewGroup.LayoutParams.WRAP_CONTENT) =
    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height).apply { topMargin = ctx.dp(topDp) }

fun logoMark(ctx: Context, sizeDp: Int): TextView = TextView(ctx).apply {
    text = "F"
    gravity = Gravity.CENTER
    textSize = sizeDp * 0.5f
    typeface = Typeface.create(Typeface.DEFAULT_BOLD, Typeface.ITALIC)
    setTextColor(Color.WHITE)
    background = GradientDrawable(GradientDrawable.Orientation.TL_BR, intArrayOf(Palette.EMBER, Palette.EMBER_DARK)).apply {
        cornerRadius = ctx.dp(sizeDp / 3).toFloat()
    }
    layoutParams = LinearLayout.LayoutParams(ctx.dp(sizeDp), ctx.dp(sizeDp))
}
