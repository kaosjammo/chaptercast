package au.com.chaptercast

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*

class MainActivity : ComponentActivity() {
    override fun onResume() {
        super.onResume()
        if (model.tab == 1 && !model.textMode) model.checkNotion()
    }

    private val model by viewModels<ListeningModel>()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) acceptShare(intent)
        setContent { ChapterCast(model) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        acceptShare(intent)
    }

    private fun acceptShare(intent: Intent) {
        val key = when (intent.action) {
            Intent.ACTION_SEND -> Intent.EXTRA_TEXT
            Intent.ACTION_PROCESS_TEXT -> Intent.EXTRA_PROCESS_TEXT
            else -> return
        }
        val text = intent.getCharSequenceExtra(key)?.toString()?.trim().orEmpty()
        val link = if (intent.action == Intent.ACTION_SEND) sharedLink(text) else null
        model.tab = 1
        model.expanded = false
        model.editQuery(link.orEmpty())
        model.textMode = link == null
        if (link == null) {
            val title = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty().lineSequence().first().take(200)
            model.selection = Selection(text, title)
        }
        // Receiving an intent never reads a page or queues a job by itself.
        setIntent(Intent(this, MainActivity::class.java))
    }

    override fun onStart() {
        super.onStart()
        model.start()
    }

    override fun onStop() {
        model.stop()
        super.onStop()
    }
}

class ListeningModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.settings
    var origin by mutableStateOf(prefs.getString("server", BuildConfig.SERVER).orEmpty())
        private set
    var tab by mutableIntStateOf(0)
    var shelf by mutableStateOf<Shelf?>(null)
    var connectionError by mutableStateOf<String?>(null)
    var query by mutableStateOf("")
    var selection by mutableStateOf(Selection("", ""))
    var textMode by mutableStateOf(false)
    var notionConfigured by mutableStateOf<Boolean?>(null)
    var supportsSignIn by mutableStateOf(false)
    var checkingNotion by mutableStateOf(false)
    private var statusCheck: Job? = null
    var searchError by mutableStateOf<String?>(null)
    var results by mutableStateOf<Search?>(null)
    var searching by mutableStateOf(false)
    var submitting by mutableStateOf(false)
    var submissionError by mutableStateOf<String?>(null)
    var voice by mutableStateOf(prefs.getString("voice", "").orEmpty())
    var expanded by mutableStateOf(false)
    var current by mutableStateOf<Recording?>(null)
    var position by mutableLongStateOf(0)
    var playing by mutableStateOf(false)
    var buffering by mutableStateOf(false)
    var failed by mutableStateOf(false)
    var rate by mutableFloatStateOf(prefs.getFloat("rate", 1f))
    var sleepMinutes by mutableIntStateOf(0)
    var seekable by mutableStateOf(true)
    var controller by mutableStateOf<MediaController?>(null)
        private set
    private var polling: Job? = null
    private var loading: Job? = null
    private var finding: Job? = null
    private var tracked: Long? = prefs.getLong("request:$origin", 0).takeIf { it > 0 }
    private var offset = 0
    private var revision = 0
    private val future = MediaController.Builder(app,
        SessionToken(app, ComponentName(app, ListeningService::class.java))).buildAsync()

    init {
        future.addListener({
            controller = runCatching { future.get() }.getOrNull()
            if (controller == null) connectionError = "Reopen ChapterCast to reconnect the player."
            syncPlayer()
        }, ContextCompat.getMainExecutor(app))
    }

    override fun onCleared() = MediaController.releaseFuture(future)

    fun connect(server: String) {
        if (server != origin) {
            revision++
            finding?.cancel()
            statusCheck?.cancel()
            notionConfigured = null
            checkingNotion = false
            supportsSignIn = false
            // A first-launch share belongs to the server the user is setting up.
            // Never carry that draft across a switch between existing servers.
            if (origin.isNotBlank()) {
                query = ""
                selection = Selection("", "")
            }
            controller?.stop()
            controller?.clearMediaItems()
            timer(0)
            shelf = null
            current = null
            expanded = false
            playing = false
            buffering = false
            failed = false
            seekable = true
            results = null
            searchError = null
            submissionError = null
            searching = false
            tracked = prefs.getLong("request:$server", 0).takeIf { it > 0 }
            offset = 0
            prefs.edit().putString("server", server).apply()
            origin = server
        }
        refresh()
    }

    fun start() {
        refresh()
        polling = viewModelScope.launch {
            var ticks = 0
            while (isActive) {
                syncPlayer()
                delay(400)
                val busy = shelf?.activity?.any { it.active } == true
                if (++ticks >= (if (busy) 5 else 75)) {
                    if (loading?.isActive != true) refresh()
                    ticks = 0
                }
            }
        }
    }

    fun stop() { polling?.cancel() }

    private fun message(e: Exception) = if (e is ServerError) e.message
        else when (e) {
            is java.net.UnknownHostException -> "Can’t find the server. Connect Tailscale, then retry."
            is java.net.SocketTimeoutException -> "The server took too long. Check the queue before retrying."
            is javax.net.ssl.SSLException -> "Couldn’t verify the secure connection. Check the server address."
            else -> "Can’t reach ChapterCast. Check Tailscale and the server address."
        }

    fun refresh(page: Int = offset) {
        if (origin.isEmpty()) return
        loading?.cancel()
        loading = viewModelScope.launch {
            try {
                val requested = prefs.getString("last:$origin", null)
                val data = Server(origin).library(page, requested, tracked)
                ensureActive()
                offset = page
                shelf = data
                connectionError = null
                if (voice !in data.voices) voice = data.voices.firstOrNull().orEmpty()
                val resume = data.resume ?: data.activity.find { it.key == requested && it.ready }
                if (requested != null && requested == current?.key && resume == null) {
                    // Only a successful lookup for this exact recording may retire it.
                    controller?.stop()
                    controller?.clearMediaItems()
                    current = null
                    expanded = false
                    playing = false
                    buffering = false
                    prefs.edit().remove("last:$origin").apply()
                }
                if (current == null && resume != null) {
                    current = resume
                    position = saved(resume)
                    syncPlayer()
                }
            } catch (e: Exception) {
                ensureActive()
                connectionError = message(e)
            }
        }
    }

    fun checkNotion() {
        if (origin.isBlank() || checkingNotion) return
        checkingNotion = true
        searchError = null
        statusCheck = viewModelScope.launch {
            try {
                val status = Server(origin).notionStatus()
                ensureActive()
                val configured = status.connected
                supportsSignIn = status.oauth
                notionConfigured = configured
                if (!configured) {
                    finding?.cancel()
                    searching = false
                    results = null
                }
                if (configured && query.isBlank() && !textMode && results == null && !searching) search()
            } catch (e: Exception) {
                ensureActive()
                notionConfigured = null
                results = null
                searchError = message(e)
            } finally {
                if (isActive) checkingNotion = false
            }
        }
    }

    fun search(more: Boolean = false) {
        finding?.cancel()
        val term = query.trim()
        val previous = if (more) results else null
        searching = true
        searchError = null
        results = previous
        finding = viewModelScope.launch {
            try {
                val page = Server(origin).search(term, previous?.cursor)
                ensureActive()
                results = Search((previous?.pages.orEmpty() + page.pages).distinctBy { it.url }, page.cursor)
            } catch (e: Exception) {
                ensureActive()
                searchError = message(e)
            } finally {
                if (isActive) searching = false
            }
        }
    }

    fun latestRequest() = tracked

    fun editQuery(value: String) {
        finding?.cancel()
        results = null
        searching = false
        query = value
        searchError = null
        submissionError = null
    }

    fun generate(url: String? = null, chapter: Long? = null, draft: Selection? = null) {
        if (submitting) return
        submitting = true
        submissionError = null
        val version = revision
        viewModelScope.launch {
            try {
                val id = Server(origin).create(url, chapter, voice, draft)
                if (version != revision) return@launch
                if (draft != null && selection == draft) selection = Selection("", "")
                tracked = id
                prefs.edit().putLong("request:$origin", id).apply()
                tab = 2
                refresh(0)
            } catch (e: Exception) {
                ensureActive()
                if (version == revision) submissionError = message(e)
            } finally { submitting = false }
        }
    }

    fun chooseVoice(value: String) {
        prefs.edit().putString("voice", value).apply()
        voice = value
    }

    fun saved(book: Recording) = prefs.getLong(book.audio(origin), 0L).coerceIn(0L, book.duration)
    fun play(book: Recording) {
        val player = controller ?: return
        if (!book.ready) return
        val id = book.audio(origin)
        if (player.currentMediaItem?.mediaId != id) {
            val metadata = MediaMetadata.Builder().setTitle(book.title).setArtist(voiceName(book.voice)).build()
            player.setMediaItem(MediaItem.Builder().setMediaId(id).setUri(id).setMediaMetadata(metadata).build(), saved(book))
        } else if (player.playbackState == Player.STATE_ENDED) player.seekTo(0)
        prefs.edit().putString("last:$origin", book.key).apply()
        current = book
        player.setPlaybackSpeed(rate)
        player.prepare()
        player.play()
        syncPlayer()
    }

    fun toggle() {
        if (playing || buffering) controller?.pause() else current?.let(::play)
        syncPlayer()
    }

    fun seek(ms: Long) {
        val book = current ?: return
        if (!seekable) return
        position = ms.coerceIn(0L, book.duration)
        if (controller?.currentMediaItem?.mediaId == book.audio(origin)) controller?.seekTo(position)
        else prefs.edit().putLong(book.audio(origin), position).apply()
    }

    fun speed(value: Float) {
        rate = value
        prefs.edit().putFloat("rate", rate).apply()
        controller?.setPlaybackSpeed(rate)
    }

    fun timer(minutes: Int) {
        val editor = prefs.edit()
        if (minutes == 0) editor.remove("sleep")
        else editor.putLong("sleep", SystemClock.elapsedRealtime() + minutes * 60000L)
        editor.apply()
        sleepMinutes = minutes
    }

    private fun syncPlayer() {
        val player = controller ?: return
        val book = current ?: return
        sleepMinutes = ((prefs.getLong("sleep", 0) - SystemClock.elapsedRealtime() + 59999) / 60000)
            .coerceAtLeast(0).toInt()
        if (player.currentMediaItem?.mediaId != book.audio(origin)) {
            playing = false
            buffering = false
            failed = false
            return
        }
        seekable = player.isCurrentMediaItemSeekable || player.playbackState != Player.STATE_READY
        playing = player.isPlaying
        buffering = player.playWhenReady && player.playbackState == Player.STATE_BUFFERING
        failed = player.playerError != null
        position = player.currentPosition.coerceIn(0L, book.duration)
    }
}
