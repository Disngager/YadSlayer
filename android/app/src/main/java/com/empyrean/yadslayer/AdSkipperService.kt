package com.empyrean.yadslayer

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.content.SharedPreferences
import android.graphics.Path
import android.graphics.Rect
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * YAdSlayer for the YouTube app.
 *  - Watches YouTube's view tree (no screenshots, no OCR).
 *  - Video ads (ad_progress_text / skip button): presses "Skip ad" as soon as it
 *    is offered and mutes media volume until the ad ends.
 *  - Overlay CTA cards ("Learn more" / "Visit site" on a normal video): opens the
 *    card's overflow menu and picks Dismiss. Never clicks the CTA, never mutes.
 *  - Logs to Download/YAdSlayer/yadslayer_log.txt (readable from the PC mount).
 */
class AdSkipperService : AccessibilityService() {

    companion object {
        const val YT = "com.google.android.youtube"
        private val SKIP_TEXT = Regex("^skip( ads?)?$", RegexOption.IGNORE_CASE)
        private val SKIP_ID = Regex("skip_ad", RegexOption.IGNORE_CASE)
        // Present only while an actual video ad is playing
        private val VIDEO_AD_ID = Regex("(ad_progress|ad_countdown|skip_ad)", RegexOption.IGNORE_CASE)
        private const val CARD_ID = "collapsible_ad_cta_overlay_container"
        // In-player ad indicators (view-id fragments) - tuned from logs over time
        private val AD_ID = Regex(
            "(ad_progress|ad_countdown|ad_badge|ad_text|ad_info|ad_title|ad_cta|player_learn_more|" +
            "visit_advertiser|ad_overlay|ad_attribution|ad_time|ad_duration|skip_ad)",
            RegexOption.IGNORE_CASE)
        private val AD_TEXT = Regex("^(ad|ad \\d+ of \\d+)( ·.*)?$", RegexOption.IGNORE_CASE)
        private val ADISH_ID = Regex("(^|_)ads?(_|$)", RegexOption.IGNORE_CASE)

        // Overlay-card handling
        private val MENU_DESC = Regex("(more|option|menu|action)", RegexOption.IGNORE_CASE)
        private val MENU_ID = Regex("(overflow|menu|more_button|contextual)", RegexOption.IGNORE_CASE)
        private val CLOSE_HINT = Regex("^(close|dismiss|hide)\\b", RegexOption.IGNORE_CASE)
        private val DISMISS_ITEM = Regex("^(dismiss|close|hide)\\b", RegexOption.IGNORE_CASE)
        private val MENU_ITEM_HINT = Regex("(report ad|why this ad|my ad center|stop seeing|about this ad)",
            RegexOption.IGNORE_CASE)
        // Anything that would open the advertiser - never touch these
        private val CTA_WORDS = Regex("(learn more|visit|install|shop|sign up|get|book|download|open|watch)",
            RegexOption.IGNORE_CASE)

        private const val MAX_NODES = 4000
        private const val CLICK_GAP_MS = 700L
        private const val MAX_CLICKS_PER_AD = 4
        private const val CARD_RETRY_MS = 2500L
        private const val MAX_CARD_TRIES = 2
        const val PREFS = "yadslayer"
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var prefs: SharedPreferences
    private lateinit var audio: AudioManager

    private var scanQueued = false
    private var inAd = false
    private var weMuted = false
    private var clicksThisAd = 0
    private var lastClick = 0L
    private val seenAdIds = HashSet<String>()

    private var cardShown = false
    private var cardTries = 0
    private var lastCardTry = 0L
    private var cardDumped = false
    private var menuPending = false

    private val scanRunnable = Runnable { scanQueued = false; scan() }

    override fun onServiceConnected() {
        prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        audio = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        YLog.init(this)
        YLog.w("SERVICE_CONNECTED v1.2-overlay")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = queueScan(100)

    private fun queueScan(delay: Long) {
        if (scanQueued) return
        scanQueued = true
        handler.postDelayed(scanRunnable, delay)
    }

    override fun onInterrupt() {}

    override fun onDestroy() {
        unmute()
        YLog.w("SERVICE_DESTROYED")
        super.onDestroy()
    }

    // -- Tree walk ------------------------------------------------------------
    private class Found {
        var skip: AccessibilityNodeInfo? = null
        var card: AccessibilityNodeInfo? = null
        var videoAd = false
        val signals = ArrayList<String>()
    }

    private fun youtubeRoots(): List<AccessibilityNodeInfo> {
        val out = ArrayList<AccessibilityNodeInfo>()
        try {
            for (w in windows) {
                val r = w.root ?: continue
                if (r.packageName == YT) out.add(r)
            }
        } catch (_: Exception) {}
        if (out.isEmpty()) rootInActiveWindow?.let { if (it.packageName == YT) out.add(it) }
        return out
    }

    private fun idOf(node: AccessibilityNodeInfo) = node.viewIdResourceName?.substringAfter(":id/") ?: ""

    private fun find(): Found {
        val f = Found()
        val stack = ArrayDeque<AccessibilityNodeInfo>()
        youtubeRoots().forEach { stack.add(it) }
        var n = 0
        while (stack.isNotEmpty() && n < MAX_NODES) {
            val node = stack.removeLast(); n++
            val id = idOf(node)
            val text = node.text?.toString()?.trim() ?: ""
            val desc = node.contentDescription?.toString()?.trim() ?: ""
            val visible = node.isVisibleToUser

            if (visible && f.skip == null &&
                (SKIP_ID.containsMatchIn(id) || SKIP_TEXT.matches(text) || SKIP_TEXT.matches(desc))) {
                f.skip = node
            }
            if (visible) {
                if (id == CARD_ID && f.card == null) f.card = node
                if (id.isNotEmpty() && VIDEO_AD_ID.containsMatchIn(id)) f.videoAd = true
                if (id.isNotEmpty() && AD_ID.containsMatchIn(id)) f.signals.add("id:$id")
                else if (AD_TEXT.matches(text)) f.signals.add("text:$text")
                else if (AD_TEXT.matches(desc)) f.signals.add("desc:$desc")
                if (id.isNotEmpty() && (ADISH_ID.containsMatchIn(id) || id.contains("skip")) && seenAdIds.add(id)) {
                    YLog.w("NEW_ID $id text='${text.take(30)}' desc='${desc.take(30)}'")
                }
            }
            for (i in 0 until node.childCount) node.getChild(i)?.let { stack.add(it) }
        }
        if (f.skip != null) f.videoAd = true
        return f
    }

    // -- Main loop ------------------------------------------------------------
    private fun scan() {
        if (!prefs.getBoolean("enabled", true)) return
        val f = find()

        // Video ads: skip + mute
        if (f.videoAd && !inAd) {
            inAd = true
            clicksThisAd = 0
            YLog.w("AD_START signals=${f.signals.distinct().take(6)} skip=${f.skip != null}")
            if (prefs.getBoolean("mute", true)) mute()
        } else if (!f.videoAd && inAd) {
            inAd = false
            YLog.w("AD_END clicks=$clicksThisAd")
            unmute()
            if (clicksThisAd > 0) prefs.edit().putInt("slain", prefs.getInt("slain", 0) + 1).apply()
        }
        f.skip?.let { trySkip(it) }

        // Overlay cards on a normal video: dismiss, no mute
        val overlayOnly = f.card != null && !f.videoAd
        if (overlayOnly && !cardShown) {
            cardShown = true
            cardTries = 0
            cardDumped = false
            YLog.w("CARD_START signals=${f.signals.distinct().take(6)}")
        } else if (!overlayOnly && cardShown) {
            cardShown = false
            YLog.w("CARD_END tries=$cardTries")
            if (cardTries > 0 && f.card == null) prefs.edit().putInt("slain", prefs.getInt("slain", 0) + 1).apply()
        }
        if (overlayOnly) handleCard(f.card!!)

        if (inAd || cardShown) queueScan(350)   // keep polling while anything is on screen
    }

    // -- Skipping -------------------------------------------------------------
    private fun clickableAncestor(node: AccessibilityNodeInfo, maxDepth: Int = 5): AccessibilityNodeInfo? {
        var cur: AccessibilityNodeInfo? = node
        var depth = 0
        while (cur != null && depth < maxDepth) {
            if (cur.isClickable) return cur
            cur = cur.parent; depth++
        }
        return null
    }

    private fun trySkip(node: AccessibilityNodeInfo) {
        val now = System.currentTimeMillis()
        if (now - lastClick < CLICK_GAP_MS || clicksThisAd >= MAX_CLICKS_PER_AD) return
        lastClick = now
        clicksThisAd++
        val target = clickableAncestor(node) ?: node
        val r = Rect().also { target.getBoundsInScreen(it) }
        val ok = target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        YLog.w("SKIP_CLICK action=${if (ok) "ok" else "fail"} id=${target.viewIdResourceName} " +
               "text='${node.text ?: node.contentDescription ?: ""}' bounds=$r")
        // If the button is still there shortly after, tap it for real.
        handler.postDelayed({
            if (find().skip != null && !r.isEmpty) tap(r)
        }, 600)
    }

    // -- Overlay cards --------------------------------------------------------
    private fun label(n: AccessibilityNodeInfo) =
        ((n.contentDescription ?: n.text)?.toString() ?: "").trim()

    private fun isCta(n: AccessibilityNodeInfo): Boolean {
        val id = idOf(n)
        return id.contains("cta_button") || CTA_WORDS.containsMatchIn(label(n))
    }

    private fun walk(root: AccessibilityNodeInfo, visit: (AccessibilityNodeInfo, Int) -> Unit) {
        val stack = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        stack.add(root to 0)
        var n = 0
        while (stack.isNotEmpty() && n < MAX_NODES) {
            val (node, d) = stack.removeLast(); n++
            visit(node, d)
            for (i in node.childCount - 1 downTo 0) node.getChild(i)?.let { stack.add(it to d + 1) }
        }
    }

    private fun dumpCard(card: AccessibilityNodeInfo) {
        walk(card) { n, d ->
            YLog.w("CARD_NODE ${"  ".repeat(d)}id=${idOf(n)} cls=${n.className?.toString()?.substringAfterLast('.')} " +
                   "text='${n.text ?: ""}' desc='${n.contentDescription ?: ""}' click=${n.isClickable} vis=${n.isVisibleToUser}")
        }
    }

    private fun handleCard(card: AccessibilityNodeInfo) {
        if (!cardDumped) { cardDumped = true; dumpCard(card) }
        val now = System.currentTimeMillis()
        if (menuPending || cardTries >= MAX_CARD_TRIES || now - lastCardTry < CARD_RETRY_MS) return
        lastCardTry = now
        cardTries++

        // 1) A direct close/dismiss button on the card
        var close: AccessibilityNodeInfo? = null
        var menu: AccessibilityNodeInfo? = null
        walk(card) { n, _ ->
            if (n === card || !n.isVisibleToUser || !n.isClickable || isCta(n)) return@walk
            val l = label(n); val id = idOf(n)
            if (close == null && (CLOSE_HINT.containsMatchIn(l) || id.contains("close") || id.contains("dismiss"))) close = n
            if (menu == null && (MENU_DESC.containsMatchIn(l) || MENU_ID.containsMatchIn(id))) menu = n
        }
        close?.let {
            val ok = it.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            YLog.w("CARD_CLOSE action=${if (ok) "ok" else "fail"} id=${idOf(it)} label='${label(it)}'")
            return
        }
        // 2) The card's overflow menu, then Dismiss
        val m = menu ?: run { YLog.w("CARD_NO_MENU try=$cardTries"); return }
        val ok = m.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        YLog.w("CARD_MENU_CLICK action=${if (ok) "ok" else "fail"} id=${idOf(m)} label='${label(m)}'")
        if (!ok) return
        menuPending = true
        handler.postDelayed({ pickDismiss(0) }, 400)
    }

    private fun pickDismiss(attempt: Int) {
        var item: AccessibilityNodeInfo? = null
        var sawMenu = false
        val labels = ArrayList<String>()
        for (root in youtubeRoots()) walk(root) { n, _ ->
            if (!n.isVisibleToUser) return@walk
            val l = label(n)
            if (l.isEmpty()) return@walk
            if (MENU_ITEM_HINT.containsMatchIn(l)) sawMenu = true
            if (DISMISS_ITEM.containsMatchIn(l) && item == null) item = n
            if (labels.size < 12 && l.length < 40) labels.add(l)
        }
        val hit = item
        if (hit != null) {
            val target = clickableAncestor(hit) ?: hit
            val ok = target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            YLog.w("CARD_DISMISS action=${if (ok) "ok" else "fail"} label='${label(hit)}'")
            menuPending = false
            queueScan(300)
            return
        }
        if (attempt < 2) { handler.postDelayed({ pickDismiss(attempt + 1) }, 300); return }
        YLog.w("CARD_NO_DISMISS menuSeen=$sawMenu items=$labels")
        // Only back out if our menu is what's open, so we never leave the video
        if (sawMenu) performGlobalAction(GLOBAL_ACTION_BACK)
        menuPending = false
    }

    private fun tap(r: Rect) {
        val path = Path().apply { moveTo(r.exactCenterX(), r.exactCenterY()) }
        val g = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 60)).build()
        val sent = dispatchGesture(g, object : GestureResultCallback() {
            override fun onCompleted(d: GestureDescription?) { YLog.w("TAP_DONE ${r.centerX()},${r.centerY()}") }
            override fun onCancelled(d: GestureDescription?) { YLog.w("TAP_CANCELLED") }
        }, null)
        if (!sent) YLog.w("TAP_REJECTED")
    }

    // -- Audio ----------------------------------------------------------------
    private fun mute() {
        if (weMuted) return
        try {
            audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_MUTE, 0)
            weMuted = true
        } catch (e: Exception) { YLog.w("MUTE_FAIL $e") }
    }

    private fun unmute() {
        if (!weMuted) return
        try { audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0) } catch (_: Exception) {}
        weMuted = false
    }
}
