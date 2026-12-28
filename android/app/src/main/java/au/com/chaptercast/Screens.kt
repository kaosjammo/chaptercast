package au.com.chaptercast

import android.content.Intent
import android.net.Uri
import androidx.compose.ui.platform.LocalContext
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.automirrored.rounded.MenuBook
import androidx.compose.material.icons.automirrored.rounded.Redo
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val Pine = Color(0xff133d38)
private val Cream = Color(0xfffaf6ec)
private val Mint = Color(0xffd9eae0)
private val Gold = Color(0xffffd59d)
private val shape = RoundedCornerShape(22.dp)
private val muted @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant

fun voiceName(id: String) = id.substringAfter('_').replace('_',' ').replaceFirstChar { it.uppercase() }
fun clock(ms: Long): String {
    val seconds = ms.coerceAtLeast(0) / 1000
    val minutes = seconds / 60
    val hours = minutes / 60
    val prefix = if (hours == 0L) "$minutes" else "$hours:${(minutes % 60).toString().padStart(2, '0')}"
    return "$prefix:${(seconds % 60).toString().padStart(2, '0')}"
}

@Composable
private fun Heading(text: String) {
    Text(text, fontFamily = FontFamily.Serif, fontSize = 30.sp, lineHeight = 36.sp)
}

@Composable
fun ChapterCast(m: ListeningModel) {
    val dark = isSystemInDarkTheme()
    val scheme = if (dark) darkColorScheme(primary = Mint, onPrimary = Pine,
        background = Color(0xff101e1b), surface = Color(0xff101e1b), onSurface = Cream,
        onBackground = Cream, secondaryContainer = Pine, onSecondaryContainer = Mint)
        else lightColorScheme(primary = Pine, onPrimary = Cream, background = Cream, surface = Cream,
            onBackground = Pine, onSurface = Pine, onSurfaceVariant = Color(0xff52665f),
            secondaryContainer = Mint, onSecondaryContainer = Pine)
    MaterialTheme(colorScheme = scheme) {
        var settings by rememberSaveable { mutableStateOf(false) }
        val book = m.current
        BackHandler(enabled = m.expanded || m.tab != 0) {
            if (m.expanded) m.expanded = false else m.tab = 0
        }
        Surface(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
                Column(Modifier.safeDrawingPadding().imePadding().widthIn(max = 680.dp)) {
                    if (m.expanded && book != null) {
                        PlayerView(m, book)
                    } else {
                        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 4.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.GraphicEq, null, Modifier.size(28.dp))
                            Text("ChapterCast", Modifier.padding(start = 6.dp).weight(1f),
                                fontFamily = FontFamily.Serif, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                            IconButton({ m.refresh() }) { Icon(Icons.Rounded.Refresh, "Refresh library") }
                            IconButton({ settings = true }) { Icon(Icons.Rounded.Settings, "Server settings") }
                        }
                        Column(Modifier.weight(1f).padding(horizontal = 20.dp)) {
                            m.connectionError?.let { ConnectionNotice(it, m) }
                            m.submissionError?.let { ErrorLine(it) }
                            if (m.submitting) {
                                LinearProgressIndicator(Modifier.fillMaxWidth())
                                Text("Requesting narration…", Modifier.padding(vertical = 6.dp))
                            }
                            when (m.tab) {
                                0 -> Library(m)
                                1 -> Notion(m)
                                else -> Queue(m)
                            }
                        }
                        if (book != null) MiniPlayer(m, book)
                        NavigationBar(containerColor = scheme.surface, windowInsets = WindowInsets(0)) {
                            val icons = listOf(Icons.Rounded.Headphones, Icons.Rounded.Description, Icons.AutoMirrored.Rounded.QueueMusic)
                            listOf("Library","Notion","Queue").forEachIndexed { index, name ->
                                NavigationBarItem(selected = m.tab == index, onClick = { m.tab = index },
                                    icon = { Icon(icons[index], null) }, label = { Text(name) })
                            }
                        }
                    }
                }
            }
        }
        if (settings || m.origin.isBlank()) {
            var address by remember { mutableStateOf(m.origin) }
            val valid = serverOrigin(address, BuildConfig.BUILD_TYPE == "debug")
            AlertDialog(onDismissRequest = { settings = false }, title = { Text("ChapterCast server") },
                text = {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        Text("Connect Tailscale on this phone, then enter the private HTTPS address.")
                        OutlinedTextField(address, { address = it }, label = { Text("Server address") },
                            placeholder = { Text("https://host.tail.ts.net") }, singleLine = true,
                            isError = address.isNotBlank() && valid == null)
                    }
                }, confirmButton = {
                    TextButton({ m.connect(valid!!); settings = false }, enabled = valid != null && !m.submitting) {
                        Text("Connect")
                    }
                }, dismissButton = {
                    if (m.origin.isNotEmpty()) TextButton({ settings = false }) { Text("Cancel") }
                })
        }
    }
}

@Composable
private fun ErrorLine(message: String) {
    Text(message, Modifier.padding(vertical = 8.dp).semantics {
        liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite
    }, color = MaterialTheme.colorScheme.error)
}

@Composable
private fun ConnectionNotice(message: String, m: ListeningModel) {
    val context = LocalContext.current
    val tailscale = context.packageManager.getLaunchIntentForPackage("com.tailscale.ipn")
    var unavailable by remember { mutableStateOf(false) }
    ErrorLine(message)
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton({ m.refresh() }) { Text("Retry") }
        TextButton({
            val intent = tailscale ?: Intent(Intent.ACTION_VIEW,
                Uri.parse("https://play.google.com/store/apps/details?id=com.tailscale.ipn"))
            unavailable = runCatching { context.startActivity(intent) }.isFailure
        }) { Text(if (tailscale == null) "Get Tailscale" else "Open Tailscale") }
    }
    if (unavailable) ErrorLine("Open Tailscale on this phone, then retry.")
}

@Composable
private fun Library(m: ListeningModel) {
    val shelf = m.shelf
    val pick = m.current ?: shelf?.books?.firstOrNull { it.ready }
    LazyColumn(contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Column(Modifier.fillMaxWidth().clip(shape).background(Pine)) {
                Coast(Modifier.fillMaxWidth().heightIn(max = 220.dp).aspectRatio(2.2f))
                Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (pick == null) "Your listening shelf" else if (m.current == null) "Ready to play"
                        else if (m.playing) "Now playing" else "Continue listening", color = Gold, fontSize = 14.sp)
                    Text(pick?.title ?: "Bring a page to life", fontFamily = FontFamily.Serif, color = Cream,
                        fontSize = 28.sp, lineHeight = 32.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    if (pick != null) Text("${voiceName(pick.voice)}  ·  ${clock(pick.duration)}", color = Mint)
                    Button(onClick = {
                        if (pick == null) m.tab = 1 else {
                            if (m.current == pick) m.toggle() else m.play(pick)
                            m.expanded = true
                        }
                    }, colors = ButtonDefaults.buttonColors(containerColor = Gold, contentColor = Pine),
                        modifier = Modifier.heightIn(min = 48.dp)) {
                        if (pick == null) Icon(Icons.Rounded.Add, null)
                        else Icon(if (m.playing) Icons.Rounded.Pause else Icons.Rounded.PlayArrow, null)
                        Spacer(Modifier.width(6.dp))
                        Text(if (pick == null) "Choose a Notion page" else if (m.playing) "Pause" else if (m.position > 0 && m.position < pick.duration) "Resume" else "Play")
                    }
                }
            }
        }
        item { Heading("Library") }
        if (shelf == null && m.connectionError == null) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
        if (shelf != null && shelf.total == 0) item {
            Text("Pages you narrate and chapters imported on your computer will appear here.", color = muted)
        }
        items(shelf?.books.orEmpty(), key = { it.key }) { RecordingRow(m, it) }
        if (shelf != null && (shelf.offset > 0 || shelf.total > 30)) item {
            Row {
                TextButton({ m.refresh(shelf.offset - 30) }, enabled = shelf.offset > 0) { Text("Newer") }
                TextButton({ m.refresh(shelf.offset + 30) }, enabled = shelf.offset + 30 < shelf.total) { Text("Older") }
            }
        }
        if (shelf?.total == 0 && shelf.activity.any { it.ready }) {
            item { Text("Voice samples", fontWeight = FontWeight.Bold) }
            items(shelf.activity.filter { it.ready }.take(2)) { RecordingRow(m, it) }
        }
    }
}

@Composable
private fun Queue(m: ListeningModel) {
    LazyColumn(contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Heading("Queue") }
        val jobs = m.shelf?.activity.orEmpty()
        if (jobs.isEmpty()) item { Text("No recent requests.", color = muted) }
        val latest = jobs.find { it.id == m.latestRequest() }
        if (latest != null) {
            item { Text("Latest request", color = muted) }
            item(key = latest.id) { RecordingRow(m, latest) }
            if (jobs.size > 1) item { Text("Other recordings", color = muted) }
        }
        items(jobs.filterNot { it == latest }.sortedByDescending { it.active }, key = { it.id }) {
            RecordingRow(m, it)
        }
    }
}

@Composable
private fun RecordingRow(m: ListeningModel, book: Recording) {
    val selected = m.current?.audio(m.origin) == book.audio(m.origin)
    Column {
        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(46.dp).clip(RoundedCornerShape(12.dp)).background(Mint), contentAlignment = Alignment.Center) {
                Icon(if (selected && m.playing) Icons.Rounded.GraphicEq else Icons.AutoMirrored.Rounded.MenuBook, null, tint = Pine)
            }
            Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                Text(book.title, fontWeight = FontWeight.SemiBold, maxLines = 3, overflow = TextOverflow.Ellipsis)
                val state = when {
                    book.ready -> clock(book.duration)
                    book.state == "running" -> "Generating ${(book.progress*100).toInt()}%"
                    else -> book.state.replaceFirstChar { it.uppercase() }
                }
                Text(listOf(voiceName(book.voice),state,if (book.id > 0) "#${book.id}" else "")
                    .filter { it.isNotBlank() }.joinToString(" · "), fontSize = 13.sp, color = muted)
            }
            if (book.ready) {
                FilledIconButton(onClick = {
                    if (selected) m.toggle() else m.play(book)
                    m.expanded = true
                }, enabled = m.controller != null, modifier = Modifier.size(48.dp)) {
                    if (selected && m.playing) Icon(Icons.Rounded.Pause, "Pause ${book.title}")
                    else Icon(Icons.Rounded.PlayArrow, "Play ${book.title}")
                }
            } else if (!book.active) {
                TextButton({ m.generate(chapter = book.chapter) }, enabled = !m.submitting && m.voice.isNotEmpty()) {
                    Text(if (book.id == 0L) "Create" else "Retry")
                }
            }
        }
        if (book.active) LinearProgressIndicator(progress = { book.progress.toFloat() }, modifier = Modifier.fillMaxWidth())
    }
}

@Composable
private fun Notion(m: ListeningModel) {
    val focus = LocalFocusManager.current
    val context = LocalContext.current
    fun openConnection() {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(m.origin + "/notion/connect"))
        try {
            context.startActivity(intent)
        } catch (_: android.content.ActivityNotFoundException) {
            m.submissionError = "Open ChapterCast in a browser to connect to Notion."
        }
    }
    val link = m.query.trim().startsWith("https://")
    val canCreate = !m.submitting && m.voice.isNotEmpty() && m.connectionError == null
    LaunchedEffect(m.origin, m.textMode, m.connectionError) {
        if (!m.textMode && m.connectionError == null) m.checkNotion()
    }
    fun submit() {
        focus.clearFocus()
        if (link) { if (canCreate) m.generate(m.query.trim()) } else m.search()
    }
    LazyColumn(contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Heading(if (m.textMode) "Narrate text" else "From Notion")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = !m.textMode, onClick = { m.textMode = false; m.submissionError = null },
                    label = { Text("Notion pages") })
                FilterChip(selected = m.textMode, onClick = { m.textMode = true; m.submissionError = null },
                    label = { Text("Shared text") })
            }
        }
        if (m.textMode) {
            item {
                Text("Share selected text from Notion or paste it here. Only the text below goes to your server.", color = muted)
            }
            item {
                OutlinedTextField(m.selection.title, { m.selection = m.selection.copy(title = it.take(200)) },
                    modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("Title (optional)") })
            }
            item {
                OutlinedTextField(m.selection.text, { m.selection = m.selection.copy(text = it) },
                    modifier = Modifier.fillMaxWidth(), minLines = 4, maxLines = 9,
                    label = { Text("Text to narrate") })
            }
            item {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically) {
                    Choice(voiceName(m.voice).ifEmpty { "Voice" }, m.shelf?.voices.orEmpty(), ::voiceName, m::chooseVoice)
                    Button({
                        focus.clearFocus()
                        m.generate(draft = m.selection)
                    }, enabled = canCreate && m.selection.text.isNotBlank(), modifier = Modifier.heightIn(min = 48.dp)) {
                        Text("Create audio")
                    }
                }
                if (m.shelf?.voices?.isEmpty() == true) ErrorLine("Set up a voice on your ChapterCast computer.")
            }
            return@LazyColumn
        }
        if (m.notionConfigured == false) {
            item {
                if (m.supportsSignIn) {
                    Text("Choose your workspace in the browser, then return here to find a page.", color = muted)
                    Button(::openConnection, Modifier.padding(top = 16.dp).fillMaxWidth().heightIn(min = 52.dp)) {
                        Icon(Icons.AutoMirrored.Rounded.OpenInNew, null)
                        Spacer(Modifier.width(10.dp))
                        Text("Connect to Notion")
                    }
                } else {
                    Text("Notion isn’t connected. You can still share selected text or paste it here.", color = muted)
                }
                if (link) Text("Your page link is ready for when you connect.", Modifier.padding(top = 8.dp))
                TextButton({ m.textMode = true }, Modifier.padding(top = 8.dp)) { Text("Use shared text") }
                TextButton({ m.checkNotion() }, enabled = !m.checkingNotion) { Text("Check connection") }
            }
            return@LazyColumn
        }
        item {
            if (m.supportsSignIn) {
                TextButton(::openConnection) { Text("Manage Notion connection") }
            }
            Text("Search your workspace or paste a Notion page link.", color = muted)
            OutlinedTextField(m.query, { m.editQuery(it.take(2048)) }, singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp), shape = RoundedCornerShape(16.dp),
                label = { Text("Page title or link") }, leadingIcon = { Icon(Icons.Rounded.Search, null) },
                trailingIcon = { if (m.query.isNotEmpty()) IconButton({ m.editQuery("") }) { Icon(Icons.Rounded.Close,"Clear") } },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { submit() }))
        }
        item {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically) {
                Choice(voiceName(m.voice).ifEmpty { "Voice" }, m.shelf?.voices.orEmpty(), ::voiceName, m::chooseVoice)
                Button(::submit, enabled = !m.searching && !m.checkingNotion && m.connectionError == null && (!link || canCreate), modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(if (link) "Create audio" else if (m.query.isBlank()) "Recent pages" else "Search")
                }
            }
            if (m.shelf?.voices?.isEmpty() == true) ErrorLine("Set up a voice on your ChapterCast computer.")
            m.searchError?.let { ErrorLine(it) }
            if (m.searching || m.checkingNotion) LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        val result = m.results
        if (result != null && result.pages.isEmpty()) item { Text("No matching pages. Try a link or check page access.") }
        items(result?.pages.orEmpty(), key = { it.url }) { page ->
            HorizontalDivider()
            Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(end = 8.dp)) {
                    Text(page.title, fontWeight = FontWeight.SemiBold)
                    Text(listOf(page.edited, "…${page.url.takeLast(6)}").filter { it.isNotBlank() }.joinToString(" · "),
                        fontSize = 13.sp, color = muted)
                }
                FilledTonalButton({ m.generate(page.url) }, enabled = canCreate, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("Create audio")
                }
            }
        }
        if (result?.cursor != null) item { TextButton({ m.search(true) }, enabled = !m.searching) { Text("More pages") } }
    }
}

@Composable
private fun <T> Choice(label: String, values: List<T>, name: (T) -> String, choose: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton({ open = true }, enabled = values.isNotEmpty(), modifier = Modifier.heightIn(min = 48.dp)) {
            Text(label)
            Icon(Icons.Rounded.ArrowDropDown, null)
        }
        DropdownMenu(open, { open = false }) {
            values.forEach { value ->
                DropdownMenuItem(text = { Text(name(value)) }, onClick = { choose(value); open = false })
            }
        }
    }
}

@Composable
private fun MiniPlayer(m: ListeningModel, book: Recording) {
    Surface(Modifier.padding(horizontal = 12.dp), shape = RoundedCornerShape(14.dp), color = Pine, contentColor = Cream) {
        Column {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).clickable { m.expanded = true }.padding(vertical = 10.dp)) {
                    Text(book.title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Bold)
                    Text(if (m.failed) "Check connection and retry" else "${clock(m.position)} / ${clock(book.duration)}",
                        color = Gold, fontSize = 13.sp)
                }
                IconButton({ m.seek(m.position - 15000) }, enabled = m.seekable) { Icon(Icons.Rounded.Replay, "Back 15 seconds") }
                IconButton(m::toggle) { PlayIcon(m) }
                IconButton({ m.expanded = true }) { Icon(Icons.Rounded.KeyboardArrowUp, "Open player") }
            }
            LinearProgressIndicator(progress = { m.position.toFloat() / book.duration.coerceAtLeast(1) },
                modifier = Modifier.fillMaxWidth(), color = Gold, trackColor = Pine)
        }
    }
}

@Composable
private fun PlayIcon(m: ListeningModel) {
    if (m.playing || m.buffering) Icon(Icons.Rounded.Pause,"Pause", Modifier.size(32.dp))
    else Icon(Icons.Rounded.PlayArrow, if (m.failed) "Retry playback" else "Play", Modifier.size(32.dp))
}

@Composable
private fun PlayerView(m: ListeningModel, book: Recording) {
    Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            IconButton({ m.expanded = false }) { Icon(Icons.Rounded.KeyboardArrowDown, "Minimise player") }
            Text("Now playing", fontWeight = FontWeight.SemiBold)
        }
        Coast(Modifier.fillMaxWidth().heightIn(max = 300.dp).aspectRatio(1.4f).clip(shape))
        Column(Modifier.fillMaxWidth()) {
            Heading(book.title)
            Text("${voiceName(book.voice)}  ·  Recording #${book.id}", color = muted)
        }
        if (m.failed) ErrorLine("Playback interrupted. Check Tailscale and press play to retry.")
        if (!m.seekable) Text("This recording only supports playback from the start.", color = muted)
        if (m.buffering) LinearProgressIndicator(Modifier.fillMaxWidth())
        var drag by remember(book) { mutableStateOf<Float?>(null) }
        Column {
            Slider(enabled = m.seekable, value = drag ?: m.position.toFloat(), onValueChange = { drag = it },
                modifier = Modifier.semantics { contentDescription = "Playback position" },
                onValueChangeFinished = { drag?.let { m.seek(it.toLong()) }; drag = null },
                valueRange = 0f..book.duration.coerceAtLeast(1L).toFloat())
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(clock(drag?.toLong() ?: m.position))
                Text(clock(book.duration))
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
            TextButton({ m.seek(m.position - 15000) }, enabled = m.seekable) { Icon(Icons.Rounded.Replay,"Back 15 seconds"); Text("15") }
            FilledIconButton(m::toggle, modifier = Modifier.size(76.dp), shape = CircleShape) { PlayIcon(m) }
            TextButton({ m.seek(m.position + 30000) }, enabled = m.seekable) { Text("30"); Icon(Icons.AutoMirrored.Rounded.Redo,"Forward 30 seconds") }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            Choice("${m.rate}×", listOf(.5f,.75f,1f,1.25f,1.5f,1.75f,2f), { "$it×" }, m::speed)
            Choice(if (m.sleepMinutes > 0) "Sleep · ${m.sleepMinutes}m" else "Sleep timer",
                listOf(0,5,10,15,30,45,60), { if (it == 0) "Off" else "$it min" }, m::timer)
        }
    }
}
