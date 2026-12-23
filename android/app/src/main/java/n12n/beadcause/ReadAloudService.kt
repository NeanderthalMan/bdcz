package n12n.beadcause

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArraySet

/**
 * Listen — a document read aloud with the screen off (bc-kb8rq).
 *
 * The page (public/readaloud.js) hands over the whole document once, as paragraphs of
 * sentence-sized chunks, and from then on this service reads it: Android's on-device
 * [TextToSpeech], queued from the paragraph you started at, under a media notification
 * with back / play-pause / next / stop that also shows on the lock screen and answers a
 * headset's buttons through a [MediaSession]. It is a foreground service of type
 * `mediaPlayback` with a partial wake lock while it speaks, which is what lets the phone
 * go in a pocket — the WebView that asked can be gone by then, and nothing here needs it.
 *
 * It behaves like the audiobook player it stands in for: it takes audio focus and pauses
 * for a call or another app's audio (resuming after a transient loss), pauses when the
 * headphones come out, and resumes mid-paragraph, from the chunk it stopped in.
 *
 * A paused reading does not hold on for ever. A pause that nothing is going to end (the
 * user, headphones out, focus lost for good) drops out of the foreground and leaves the
 * notification behind as an ordinary one: swiping it away stops the service, and so does
 * [IDLE_MS] of nobody pressing play. A pause for a transient focus loss stays in the
 * foreground, since the service resumes it itself when focus comes back. Stopping releases the engine, the media
 * session and audio focus (bc-xl7n.445.5).
 *
 * Whatever is on screen follows along through [listeners]: each activity whose WebView
 * shows a page registers one with [SpeechBridge.install], and gets every event as the
 * JSON the page's `readaloud.native()` reads — `at`, `state`, `end`, `error`.
 *
 * Platform media classes only (`android.media.session`, `Notification.MediaStyle`), so
 * this adds no dependency.
 */
class ReadAloudService : Service() {

    companion object {
        const val CHANNEL = "reading_v1"
        private const val NOTIFICATION_ID = 0x5eada
        private const val ACTION_PLAY = "n12n.beadcause.read.PLAY"
        private const val ACTION_TOGGLE = "n12n.beadcause.read.TOGGLE"
        private const val ACTION_PREV = "n12n.beadcause.read.PREV"
        private const val ACTION_NEXT = "n12n.beadcause.read.NEXT"
        private const val ACTION_STOP = "n12n.beadcause.read.STOP"
        /** Longer than any chapter takes to read; released on every pause and stop anyway. */
        private const val WAKE_MS = 4 * 60 * 60 * 1000L
        /** How long a paused reading waits for play before it stops itself. */
        private const val IDLE_MS = 30 * 60 * 1000L

        /** Every on-screen page that wants to follow along. Called on the main thread. */
        val listeners = CopyOnWriteArraySet<(String) -> Unit>()

        /** The document, handed over by [SpeechBridge.speak] before the service starts. */
        @Volatile private var pending: Doc? = null
        @Volatile private var running: ReadAloudService? = null
        private val main = Handler(Looper.getMainLooper())

        fun play(ctx: Context, doc: Doc) {
            pending = doc
            val live = running
            if (live != null) main.post { live.load() }
            else ContextCompat.startForegroundService(ctx, Intent(ctx, ReadAloudService::class.java).setAction(ACTION_PLAY))
        }

        /** Run [block] on the live service, on the main thread; nothing when none is running. */
        fun onService(block: ReadAloudService.() -> Unit) {
            main.post { running?.block() }
        }

        /** What is being read, for a page opened while it already is. */
        fun state(): String = running?.stateJson()?.toString() ?: JSONObject().put("active", false).toString()

        fun emit(json: JSONObject) {
            val s = json.toString()
            main.post { listeners.forEach { it(s) } }
        }
    }

    /** One document: paragraphs of chunks, and where in them to start. */
    class Doc(
        val id: String,
        val title: String,
        val url: String,
        val paras: List<List<String>>,
        val p: Int,
        val k: Int,
        val rate: Float,
    ) {
        companion object {
            fun parse(json: String): Doc {
                val o = JSONObject(json)
                val arr = o.getJSONArray("paras")
                val paras = (0 until arr.length()).map { i ->
                    val c = arr.optJSONArray(i) ?: JSONArray()
                    (0 until c.length()).map { c.optString(it) }.filter { it.isNotBlank() }
                }
                return Doc(
                    o.optString("id"), o.optString("title"), o.optString("url"), paras,
                    o.optInt("p"), o.optInt("k"), o.optDouble("rate", 1.0).toFloat(),
                )
            }
        }
    }

    private var tts: TextToSpeech? = null
    private var ready = false
    private var doc: Doc? = null
    private var p = 0
    private var k = 0
    private var playing = false
    private var rate = 1f
    /** Bumped on every stop of the engine, so a late callback from an old queue is ignored. */
    @Volatile private var gen = 0
    private var resumeOnFocus = false
    /** Posted on pause, taken back on play: a reading left paused this long is over. */
    private val idleStop = Runnable { if (!playing) stopAll() }

    private lateinit var session: MediaSession
    private lateinit var audio: AudioManager
    private var focus: AudioFocusRequest? = null
    private var wake: PowerManager.WakeLock? = null
    private var noisyRegistered = false

    private val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    /** Headphones out: pause, as every audio app does, rather than read to the room. */
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            if (i.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && playing) pause()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = this
        audio = getSystemService(AUDIO_SERVICE) as AudioManager
        ensureChannel(this)
        session = MediaSession(this, "beadcause-read").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() = resume()
                override fun onPause() = pause()
                override fun onSkipToNext() = seek(p + 1)
                override fun onSkipToPrevious() = seek(if (k > 0) p else p - 1)
                override fun onStop() = stopAll()
            })
            isActive = true
        }
        tts = TextToSpeech(this) { status ->
            ready = status == TextToSpeech.SUCCESS
            if (!ready) {
                emit(JSONObject().put("e", "error").put("msg", "no text-to-speech engine on this phone"))
                stopAll()
                return@TextToSpeech
            }
            tts?.setAudioAttributes(attrs)
            tts?.setOnUtteranceProgressListener(Progress())
            if (pending != null) load()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY -> {
                // Only PLAY comes through startForegroundService, which has five seconds
                // to say so or the app is killed. The notification's buttons and its
                // delete intent are plain startService calls, and a paused reading is
                // out of the foreground on purpose: going back in from the background
                // just to handle a Stop would throw on Android 12+.
                startForegroundNow()
                if (ready) load()
            }
            ACTION_TOGGLE -> if (playing) pause() else resume()
            ACTION_PREV -> seek(if (k > 0) p else p - 1)
            ACTION_NEXT -> seek(p + 1)
            ACTION_STOP -> stopAll()
        }
        // A button on a notification left over from an earlier run starts a service with
        // nothing to read; it should not stay started.
        if (doc == null && pending == null) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = null
        // Ended by the system rather than stopAll() or finished() (a detached, paused
        // service can be): tell the page, or its bar keeps offering a Play that goes nowhere.
        doc?.let { emit(JSONObject().put("e", "state").put("id", it.id).put("active", false).put("playing", false)) }
        doc = null
        gen++
        main.removeCallbacks(idleStop)
        tts?.stop()
        tts?.shutdown()
        tts = null
        session.isActive = false
        session.release()
        releaseWake()
        dropFocus()
        unregisterNoisy()
        // A paused reading's notification is detached from the service, so stopping the
        // foreground does not take it down; cancel it by id.
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).cancel(NOTIFICATION_ID)
        super.onDestroy()
    }

    /* --------------------------------------------------------------- control */

    /** Take the pending document and read it from where the page said. */
    fun load() {
        val d = pending ?: return
        pending = null
        doc = d
        rate = d.rate
        p = d.p.coerceIn(0, (d.paras.size - 1).coerceAtLeast(0))
        k = d.k.coerceAtLeast(0)
        session.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, d.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, "Beadcause")
                .build(),
        )
        speakFrom(p, k)
    }

    /**
     * Pause. [transient] is a pause the service means to end itself, when audio focus
     * comes back: that one stays in the foreground, because a detached service in the
     * background is stopped within a minute or so and could not get back into the
     * foreground to resume on Android 12+. Every other pause (the user, headphones out,
     * focus lost for good, an engine error) has nothing coming to end it, so it detaches.
     */
    fun pause(transient: Boolean = false) {
        if (!playing) return
        gen++
        tts?.stop()
        playing = false
        releaseWake()
        unregisterNoisy()
        if (!transient) resumeOnFocus = false
        changed()
        if (!transient) detach()
    }

    /**
     * Out of the foreground, notification kept: it can be swiped away now (its delete
     * intent stops the service), and if nobody comes back the idle timer ends it.
     */
    private fun detach() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
        main.removeCallbacks(idleStop)
        main.postDelayed(idleStop, IDLE_MS)
    }

    fun resume() {
        if (doc == null || playing) return
        speakFrom(p, k)
    }

    fun seek(to: Int) {
        val d = doc ?: return
        speakFrom(to.coerceIn(0, d.paras.size - 1), 0)
    }

    fun setRate(r: Float) {
        rate = r.coerceIn(0.5f, 3f)
        // A new rate applies to what is queued next, so re-queue from the chunk being read.
        if (playing) speakFrom(p, k)
    }

    fun stopAll() {
        gen++
        tts?.stop()
        playing = false
        val id = doc?.id.orEmpty()
        doc = null
        emit(JSONObject().put("e", "state").put("id", id).put("active", false).put("playing", false))
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun speakFrom(fromP: Int, fromK: Int) {
        val d = doc ?: return
        val engine = tts ?: return
        if (!takeFocus()) {
            emit(JSONObject().put("e", "error").put("id", d.id).put("msg", "another app is holding the audio"))
            // Not playing and not going to by itself: a PLAY that never got to speak
            // must not sit in the foreground holding the engine until Stop is pressed.
            // Detaching also drops a resume still owed from a transient pause: a later
            // focus gain would otherwise resume from the background, where Android 12+
            // refuses startForeground (hidden by runCatching) and the reading goes on
            // unprotected.
            if (!playing) {
                resumeOnFocus = false
                detach()
            }
            return
        }
        gen++
        val g = gen
        engine.stop()
        engine.setSpeechRate(rate)
        p = fromP
        k = fromK
        var queued = 0
        for (i in fromP until d.paras.size) {
            val chunks = d.paras[i]
            for (j in (if (i == fromP) fromK else 0) until chunks.size) {
                engine.speak(chunks[j], TextToSpeech.QUEUE_ADD, Bundle(), "$g:$i:$j")
                queued++
            }
        }
        if (queued == 0) return finished(g)
        playing = true
        // Playing again by any road cancels a resume still owed from a transient loss,
        // or a later focus gain would restart a reading the user has since paused.
        resumeOnFocus = false
        main.removeCallbacks(idleStop)
        // Back into the foreground after a pause. From the background (a headset button)
        // Android 12+ may refuse that; the reading still goes on, under the wake lock.
        runCatching { startForegroundNow() }
        holdWake()
        registerNoisy()
        changed()
        at(fromP, fromK)
    }

    private fun at(i: Int, j: Int) {
        p = i
        k = j
        emit(JSONObject().put("e", "at").put("id", doc?.id.orEmpty()).put("p", i).put("k", j))
        notifyNow()
    }

    private fun finished(g: Int) {
        if (g != gen) return
        val id = doc?.id.orEmpty()
        emit(JSONObject().put("e", "end").put("id", id))
        playing = false
        doc = null
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private inner class Progress : UtteranceProgressListener() {
        private fun parse(id: String?): Triple<Int, Int, Int>? =
            id?.split(':')?.takeIf { it.size == 3 }?.let { Triple(it[0].toInt(), it[1].toInt(), it[2].toInt()) }

        override fun onStart(utteranceId: String?) {
            val (g, i, j) = parse(utteranceId) ?: return
            main.post { if (g == gen) at(i, j) }
        }

        override fun onDone(utteranceId: String?) {
            val (g, i, j) = parse(utteranceId) ?: return
            main.post {
                val d = doc
                if (g == gen && d != null && i == d.paras.size - 1 && j == d.paras[i].size - 1) finished(g)
            }
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) = onError(utteranceId, TextToSpeech.ERROR)

        override fun onError(utteranceId: String?, errorCode: Int) {
            val (g, _, _) = parse(utteranceId) ?: return
            main.post {
                if (g != gen) return@post
                emit(JSONObject().put("e", "error").put("id", doc?.id.orEmpty()).put("msg", "speech engine error $errorCode"))
                pause()
            }
        }
    }

    /* ------------------------------------------------------- focus and power */

    private val onFocus = AudioManager.OnAudioFocusChangeListener { change ->
        main.post {
            when (change) {
                AudioManager.AUDIOFOCUS_LOSS -> {
                    // Already paused for a transient loss, and still in the foreground
                    // waiting for focus that is now not coming back: detach as well.
                    val waiting = resumeOnFocus && !playing && doc != null
                    resumeOnFocus = false
                    if (waiting) detach() else pause()
                }
                // setWillPauseWhenDucked(true) leaves ducking to us, and speech talked
                // over at full volume is no better than speech under a nav prompt: pause.
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                    if (playing) {
                        resumeOnFocus = true
                        pause(transient = true)
                    }
                }
                AudioManager.AUDIOFOCUS_GAIN -> if (resumeOnFocus) {
                    resumeOnFocus = false
                    resume()
                }
            }
        }
    }

    private fun takeFocus(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val req = focus ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attrs)
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener(onFocus, main)
            .build()
            .also { focus = it }
        return audio.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun dropFocus() {
        focus?.let { audio.abandonAudioFocusRequest(it) }
    }

    @SuppressLint("WakelockTimeout")
    private fun holdWake() {
        val w = wake ?: (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "beadcause:readaloud")
            .apply { setReferenceCounted(false) }
            .also { wake = it }
        w.acquire(WAKE_MS)
    }

    private fun releaseWake() {
        wake?.takeIf { it.isHeld }?.release()
    }

    private fun registerNoisy() {
        if (noisyRegistered) return
        ContextCompat.registerReceiver(
            this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        noisyRegistered = true
    }

    private fun unregisterNoisy() {
        if (!noisyRegistered) return
        runCatching { unregisterReceiver(noisy) }
        noisyRegistered = false
    }

    /* ---------------------------------------------------------- notification */

    fun stateJson(): JSONObject {
        val d = doc ?: return JSONObject().put("active", false)
        return JSONObject().put("active", true).put("id", d.id).put("title", d.title)
            .put("p", p).put("k", k).put("playing", playing).put("rate", rate.toDouble())
    }

    /** Tell the pages, the media session and the notification that playing/paused changed. */
    private fun changed() {
        val d = doc ?: return
        emit(stateJson().put("e", "state"))
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_STOP,
                )
                .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, p.toLong(), 1f)
                .build(),
        )
        if (d.paras.isNotEmpty()) notifyNow()
    }

    private fun startForegroundNow() {
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
        ServiceCompat.startForeground(this, NOTIFICATION_ID, build(), type)
    }

    private fun notifyNow() {
        if (doc == null) return
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION_ID, build())
    }

    private fun serviceIntent(act: String): PendingIntent = PendingIntent.getService(
        this, act.hashCode(), Intent(this, ReadAloudService::class.java).setAction(act),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun action(icon: Int, title: String, act: String): Notification.Action =
        Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon), title, serviceIntent(act)).build()

    /**
     * Tapping the notification goes back to the document — the reader for a /doc, the app
     * for a view. CLEAR_TOP + SINGLE_TOP bring back the reader already open rather than
     * stacking a second one ([DocActivity.onNewIntent] loads the URL only if it is a
     * different document). The first notification is posted before [load] has moved the
     * document out of [pending], so that counts too.
     */
    private fun openIntent(): PendingIntent {
        val url = (doc ?: pending)?.url.orEmpty()
        val i = if (url.contains("/doc?")) {
            Intent(this, DocActivity::class.java).setData(Uri.parse(url))
        } else {
            Intent(this, MainActivity::class.java)
        }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(this, 0x5eadb, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun build(): Notification {
        val d = doc ?: pending
        val total = d?.paras?.size ?: 0
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(d?.title ?: "Reading aloud")
            .setContentText(if (total > 0) "¶ ${p + 1} of $total" else "Starting…")
            .setContentIntent(openIntent())
            // Only a paused reading stops on a swipe; where a playing notification can be
            // dismissed (Android 14+), that should not end the reading.
            .apply { if (!playing) setDeleteIntent(serviceIntent(ACTION_STOP)) }
            .setOngoing(playing)
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(action(android.R.drawable.ic_media_previous, "Back", ACTION_PREV))
            .addAction(
                if (playing) action(android.R.drawable.ic_media_pause, "Pause", ACTION_TOGGLE)
                else action(android.R.drawable.ic_media_play, "Play", ACTION_TOGGLE),
            )
            .addAction(action(android.R.drawable.ic_media_next, "Next", ACTION_NEXT))
            .addAction(action(android.R.drawable.ic_menu_close_clear_cancel, "Stop", ACTION_STOP))
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
    }

    private fun ensureChannel(ctx: Context) {
        val mgr = ctx.getSystemService(NotificationManager::class.java)
        if (mgr.getNotificationChannel(CHANNEL) != null) return
        mgr.createNotificationChannel(
            NotificationChannel(CHANNEL, "Reading aloud", NotificationManager.IMPORTANCE_LOW).apply {
                description = "The play/pause control while a document is read to you"
                setShowBadge(false)
            },
        )
    }
}

/**
 * The page's half of [ReadAloudService], as `window.BeadcauseSpeech`.
 *
 * Installed on every WebView that can show a document — the reader ([DocActivity]) and
 * the app itself ([MainActivity], whose repo views show briefs). Method names are the
 * contract with public/readaloud.js, and test/readaloud.mjs holds the two to it.
 */
class SpeechBridge private constructor(private val ctx: Context) {

    companion object {
        /** Put the bridge on [web] and forward the service's events to it. Returns the undo. */
        fun install(ctx: Context, web: WebView): () -> Unit {
            web.addJavascriptInterface(SpeechBridge(ctx.applicationContext), "BeadcauseSpeech")
            val forward: (String) -> Unit = { json ->
                web.evaluateJavascript(
                    "window.beadcause && window.beadcause.readaloud && window.beadcause.readaloud.native(${JSONObject.quote(json)});",
                    null,
                )
            }
            ReadAloudService.listeners.add(forward)
            return { ReadAloudService.listeners.remove(forward) }
        }
    }

    /** Whether there is an engine to speak with. Needs the TTS_SERVICE `<queries>` entry on Android 11+. */
    @JavascriptInterface
    fun speechAvailable(): Boolean =
        ctx.packageManager.queryIntentServices(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0).isNotEmpty()

    @JavascriptInterface
    fun speak(json: String) {
        val doc = runCatching { ReadAloudService.Doc.parse(json) }.getOrNull() ?: return
        if (doc.paras.isEmpty()) return
        ReadAloudService.play(ctx, doc)
    }

    @JavascriptInterface
    fun pause() = ReadAloudService.onService { this.pause() }

    @JavascriptInterface
    fun resume() = ReadAloudService.onService { this.resume() }

    @JavascriptInterface
    fun seek(p: Int) = ReadAloudService.onService { this.seek(p) }

    @JavascriptInterface
    fun setRate(r: String) {
        val v = r.toFloatOrNull() ?: return
        ReadAloudService.onService { this.setRate(v) }
    }

    @JavascriptInterface
    fun stop() = ReadAloudService.onService { this.stopAll() }

    @JavascriptInterface
    fun speechState(): String = ReadAloudService.state()
}
