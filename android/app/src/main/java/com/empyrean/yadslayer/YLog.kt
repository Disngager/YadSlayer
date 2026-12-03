package com.empyrean.yadslayer

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/** Rolling log in Download/YAdSlayer/yadslayer_log.txt (last 600 lines). */
object YLog {
    private const val NAME = "yadslayer_log.txt"
    private val REL = Environment.DIRECTORY_DOWNLOADS + "/YAdSlayer/"
    private val io = Executors.newSingleThreadExecutor()
    private val lines = ArrayDeque<String>()
    private var ctx: Context? = null
    private var uri: Uri? = null
    private var flushQueued = false
    private val fmt = SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US)

    fun init(c: Context) {
        ctx = c.applicationContext
        io.execute {
            try {
                uri = findOrCreate()
                uri?.let { u ->
                    ctx!!.contentResolver.openInputStream(u)?.bufferedReader()?.useLines { seq ->
                        seq.forEach { synchronized(lines) { lines.addLast(it); if (lines.size > 600) lines.removeFirst() } }
                    }
                }
            } catch (_: Exception) {}
        }
    }

    fun w(msg: String) {
        android.util.Log.i("YAdSlayer", msg)
        synchronized(lines) {
            lines.addLast("${fmt.format(Date())}  $msg")
            if (lines.size > 600) lines.removeFirst()
            if (flushQueued) return
            flushQueued = true
        }
        io.execute {
            Thread.sleep(500)
            val snapshot = synchronized(lines) { flushQueued = false; lines.joinToString("\n", postfix = "\n") }
            try {
                val u = uri ?: findOrCreate().also { uri = it } ?: return@execute
                ctx?.contentResolver?.openOutputStream(u, "wt")?.use { it.write(snapshot.toByteArray()) }
            } catch (e: Exception) {
                uri = null   // file deleted/renamed — recreate next time
                android.util.Log.w("YAdSlayer", "log write failed: $e")
            }
        }
    }

    private fun findOrCreate(): Uri? {
        val c = ctx ?: return null
        val cr = c.contentResolver
        val col = MediaStore.Downloads.EXTERNAL_CONTENT_URI
        cr.query(col, arrayOf(MediaStore.MediaColumns._ID),
            "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?",
            arrayOf(NAME, REL), null)?.use { cur ->
            if (cur.moveToFirst()) return Uri.withAppendedPath(col, cur.getLong(0).toString())
        }
        val v = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, NAME)
            put(MediaStore.MediaColumns.MIME_TYPE, "text/plain")
            put(MediaStore.MediaColumns.RELATIVE_PATH, REL)
        }
        return cr.insert(col, v)
    }
}
