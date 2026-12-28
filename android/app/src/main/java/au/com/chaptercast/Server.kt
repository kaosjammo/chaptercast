package au.com.chaptercast

import java.net.URI
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

fun serverOrigin(input: String, development: Boolean = false): String? {
    val value = input.trim().trimEnd('/')
    if (development && value == "http://127.0.0.1:18773") return value
    val uri = runCatching { URI(value) }.getOrNull() ?: return null
    val host = uri.host ?: return null
    if (uri.scheme != "https" || !host.endsWith(".ts.net") || uri.userInfo != null ||
        uri.path != "" || uri.query != null || uri.fragment != null ||
        (uri.port != -1 && uri.port !in 1..65535)) return null
    return value
}

fun sharedLink(text: String): String? = Regex("""https://[^\s<>]+""").findAll(text)
    .map { it.value.trimEnd('.', ',', ')') }
    .firstOrNull {
        val host = runCatching { URI(it).host }.getOrNull()
        host in setOf("notion.so", "www.notion.so", "app.notion.com", "notion.site") ||
            host?.endsWith(".notion.site") == true
    }

data class Selection(val text: String, val title: String) {
    val displayTitle get() = title.trim().ifEmpty { "Shared text" }
}

data class Page(val title: String, val url: String, val edited: String)
data class ConnectionStatus(val connected: Boolean, val oauth: Boolean)
data class Search(val pages: List<Page>, val cursor: String?)
data class Recording(val chapter: Long, val id: Long, val title: String, val voice: String,
                     val state: String, val progress: Double, val format: String?, val duration: Long) {
    val key get() = "$chapter/$id"
    val active get() = state == "queued" || state == "running"
    val ready get() = state == "completed" && format != null
    fun audio(origin: String) = "$origin/api/jobs/$id/outputs/$format?inline=true"
}
data class Shelf(val books: List<Recording>, val activity: List<Recording>, val voices: List<String>,
                 val offset: Int, val total: Int, val resume: Recording?)

private fun JSONArray.objects() = List(length()) { getJSONObject(it) }

private fun recording(chapter: JSONObject, job: JSONObject): Recording {
    val outputs = job.getJSONArray("outputs").objects()
    val output = outputs.firstOrNull { it.optString("format") == "opus" }
        ?: outputs.firstOrNull { it.optString("format") == "m4a" }
    return Recording(chapter.getLong("id"), job.getLong("id"), chapter.getString("title"),
        job.getString("voice"), job.getString("status"), job.optDouble("progress", 0.0),
        output?.getString("format"), ((output?.optDouble("duration_seconds", 0.0) ?: 0.0) * 1000).toLong())
}

class ServerError(message: String) : Exception(message)

class Server(val origin: String) {
    private suspend fun request(path: String, body: JSONObject? = null) = withContext(Dispatchers.IO) {
        val connection = URL(origin + path).openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8000
            connection.readTimeout = 30000
            connection.useCaches = false
            if (body != null) {
                connection.requestMethod = "POST"
                connection.setRequestProperty("Origin", origin)
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            if (connection.responseCode !in 200..299) {
                val message = connection.errorStream?.bufferedReader()?.use { reader ->
                    runCatching { JSONObject(reader.readText()).optString("message") }.getOrNull()
                }
                throw ServerError(message?.takeIf { it.isNotBlank() } ?: "Check the ChapterCast server address.")
            }
            connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
        } finally {
            connection.disconnect()
        }
    }

    suspend fun library(offset: Int, last: String?, tracked: Long?): Shelf {
        val resume = last?.takeIf { it.matches(Regex("""\d+/\d+""")) }
        val params = "?offset=$offset&limit=30" +
            (resume?.let { "&resume_chapter=${it.substringBefore('/')}&resume_job=${it.substringAfter('/')}" } ?: "") +
            (tracked?.let { "&track_job=$it" } ?: "")
        val result = request("/api/library$params")
        val books = result.getJSONArray("chapters").objects().flatMap { chapter ->
            val jobs = chapter.getJSONArray("jobs").objects()
            if (jobs.isEmpty()) listOf(Recording(chapter.getLong("id"), 0, chapter.getString("title"),
                "", "saved", 0.0, null, 0)) else jobs.map { recording(chapter, it) }
        }
        val jobs = result.getJSONArray("jobs").objects() + result.optJSONArray("tracked_jobs")?.objects().orEmpty()
        val activity = jobs.map { job ->
            recording(JSONObject().put("id", job.getLong("chapter_id")).put("title", job.getString("title")), job)
        }
        val voices = result.getJSONObject("worker").getJSONArray("voices")
        val restored = result.optJSONObject("resume")?.let { recording(it.getJSONObject("chapter"), it.getJSONObject("job")) }
        return Shelf(books, activity, List(voices.length()) { voices.getString(it) }, offset, result.getInt("total"), restored)
    }

    suspend fun notionStatus() = request("/api/import/notion/status").let {
        ConnectionStatus(it.getBoolean("configured"), it.optBoolean("oauth"))
    }

    suspend fun search(query: String, cursor: String?): Search {
        val result = request("/api/import/notion/search", JSONObject().put("query", query).put("cursor", cursor))
        return Search(result.getJSONArray("pages").objects().map {
            Page(it.getString("title"), it.getString("url"), it.getString("edited"))
        }, if (result.isNull("cursor")) null else result.getString("cursor"))
    }

    suspend fun create(url: String?, chapter: Long?, voice: String, selection: Selection?): Long {
        require(listOfNotNull(url, chapter, selection).size == 1)
        val body = JSONObject().put("voice", voice)
        val job = when {
            selection != null -> request("/api/import/selection", body.put("text", selection.text)
                .put("title", selection.displayTitle)).getJSONObject("job")
            url != null -> request("/api/import/notion", body.put("url", url)).getJSONObject("job")
            else -> request("/api/jobs", body.put("chapter_id", chapter))
        }
        return job.getLong("id")
    }
}
