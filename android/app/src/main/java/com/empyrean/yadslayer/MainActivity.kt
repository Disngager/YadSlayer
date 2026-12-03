package com.empyrean.yadslayer

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.Switch
import android.widget.TextView

class MainActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var count: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences(AdSkipperService.PREFS, Context.MODE_PRIVATE)
        val pad = (20 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 2, pad, pad)
            setBackgroundColor(Color.parseColor("#080808"))
        }
        fun label(t: String, size: Float, color: String) = TextView(this).apply {
            text = t; textSize = size; setTextColor(Color.parseColor(color)); setPadding(0, pad / 3, 0, pad / 3)
        }
        root.addView(label("YAdSlayer", 30f, "#00ff88"))
        root.addView(label("EMPYREAN LABS · YouTube app", 12f, "#555555"))
        status = label("", 16f, "#cccccc"); root.addView(status)
        count = label("", 16f, "#00ff88"); root.addView(count)

        root.addView(Button(this).apply {
            text = "1. Open Accessibility settings"
            setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        })
        root.addView(Button(this).apply {
            text = "If greyed out: App info → ⋮ → Allow restricted settings"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            }
        })
        root.addView(Switch(this).apply {
            text = "Skipping enabled"; setTextColor(Color.WHITE)
            isChecked = prefs.getBoolean("enabled", true)
            setOnCheckedChangeListener { _, v -> prefs.edit().putBoolean("enabled", v).apply() }
        })
        root.addView(Switch(this).apply {
            text = "Mute ads until skipped"; setTextColor(Color.WHITE)
            isChecked = prefs.getBoolean("mute", true)
            setOnCheckedChangeListener { _, v -> prefs.edit().putBoolean("mute", v).apply() }
        })
        root.addView(label("Log: Download/YAdSlayer/yadslayer_log.txt", 11f, "#444444").apply { gravity = Gravity.START })
        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        val prefs = getSharedPreferences(AdSkipperService.PREFS, Context.MODE_PRIVATE)
        val me = ComponentName(this, AdSkipperService::class.java).flattenToString()
        val on = (Settings.Secure.getString(contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: "")
            .split(':').any { it.equals(me, ignoreCase = true) }
        status.text = if (on) "● Service ON — watching YouTube" else "○ Service OFF — enable it in Accessibility"
        status.setTextColor(Color.parseColor(if (on) "#00ff88" else "#ff5555"))
        count.text = "Ads slain: ${prefs.getInt("slain", 0)}"
    }
}
