package com.forge.receiver.gameplay

import android.content.Context

/** Remembers the phone's touch-control layout between runs. A damaged or invalid save quietly falls back to the default. */
object ControlLayoutStore {
    private const val PREFS = "forge.receiver.layout.v1"
    private const val KEY = "layout"

    fun load(context: Context): ControlLayout {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
        return ControlLayoutOps.fromJson(raw) ?: DefaultLayouts.action()
    }

    fun save(context: Context, layout: ControlLayout): Boolean {
        if (!ControlLayoutOps.isValid(layout)) return false
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY, ControlLayoutOps.toJson(layout)).commit()
    }

    fun loadStyle(context: Context): PadStyle =
        if (context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("style", "xbox") == "ps") PadStyle.PS else PadStyle.XBOX

    fun saveStyle(context: Context, style: PadStyle) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("style", if (style == PadStyle.PS) "ps" else "xbox").apply()
    }

    fun reset(context: Context): ControlLayout {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY).commit()
        return DefaultLayouts.action()
    }
}
