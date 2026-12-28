# ChapterCast

A private chapter-to-audiobook tool. Send a Notion page, text or a supported chapter link from your phone. Your desktop generates the narration locally, ready to play or download on your phone.

## Get started

- **Using Android?** Open **Help** on your private server for the native app if the host has supplied it. See the [Android guide](android/README.md) for building and installing the Kotlin app.
- **Setting up ChapterCast for the first time?** Follow the [installation guide](docs/INSTALL.md) to start it on a Linux computer and connect your phone privately.
- **Already have a private ChapterCast link?** [Add ChapterCast to your iPhone or Android home screen](docs/USER-GUIDE.md#add-chaptercast-to-your-phone).
- **Ready to listen?** The [user guide](docs/USER-GUIDE.md) covers imports, voice settings, playback and offline downloads.

**Status:** implementation in progress. Local narration, player and offline shell are implemented. Portable user-service preparation and private deployment instructions are available; controller activation and deployed HTTPS acceptance remain pending.

## MVP architecture

- Python FastAPI backend and a small responsive browser interface.
- SQLite metadata and durable single-worker generation queue.
- Kokoro local TTS, initially CPU-first with bounded threads and a British English voice.
- FFmpeg mono Opus at a nominal 32 kbps, plus AAC/M4A for compatible players.
- Loopback-bound desktop service, privately exposed using Tailscale Serve HTTPS.
- Downloadable complete chapter files; downloaded playback does not require server connectivity.

The repository is public. Chapter text, uploaded books, narration outputs, models, credentials, runtime state and device-specific deployment evidence remain local and are not distributed in this repository.

## Sequential backlog

1. [Application foundation and tests](../../issues/1)
2. [Safe text, TXT/EPUB and chapter-URL import](../../issues/2)
3. [Durable single-worker queue and recovery](../../issues/3)
4. [Real Kokoro narration and compact audio](../../issues/4)
5. [Responsive library and player](../../issues/5)
6. [Installable shell and downloaded playback](../../issues/6)
7. [Safety and end-to-end verification](../../issues/7)
8. [Private desktop/Tailscale deployment](../../issues/8)

## Important limitations

AO3 and FanFiction.net may block automated requests. If a provider blocks an import, paste the chapter text or upload a file instead.

A native Android client, whole-story crawling, character-specific voices and paid cloud narration are outside the first version. Browser media and offline behaviour must be tested and reported honestly; a manifest or mobile viewport alone does not prove physical-phone screen-off playback.

## Development and operation

The foundation provides a health route, a static mobile shell and SQLite metadata
tables for chapters, jobs, chunk checkpoints and audio outputs. Text, TXT, PDF, EPUB
chapter selection and bounded AO3 and FanFiction.net chapter imports are implemented. A
durable server-owned queue is implemented behind a synthesis/encoding adapter.
Local CPU Kokoro narration and FFmpeg export are available after explicit model
setup (issue #4). Without setup, jobs remain queued. The persistent library and responsive chapter player are implemented (issue #5).

Use Python **3.11 or 3.12** and [uv](https://docs.astral.sh/uv/). From the repository
root, install the locked dependencies in the project's `.venv`:

```sh
export UV_CACHE_DIR="$PWD/.runtime/uv-cache"
export UV_PYTHON_DOWNLOADS=never
uv sync --locked --extra dev --python 3.11
uv run --extra dev pytest -q
```

The `dev` extra contains the unit/API test dependencies. Tests use temporary
databases and in-process HTTP requests; they need no credentials, models, FFmpeg,
TTS service or external integration. Queue publication tests use original
synthetic PCM with real FFmpeg/ffprobe when those executables are installed;
those tests explicitly skip when they are unavailable. They do not prove Kokoro
narration. CI runs this suite on Python 3.11 and 3.12.
Dependency installation requires access to PyPI. If `uv` is outside your PATH,
use its existing absolute executable path rather than installing a duplicate.

Start a foreground local development server (this does not install or activate a
service):

```sh
uv run chaptercast
# Equivalent: uv run python -m chaptercast
```

Open `http://127.0.0.1:8000/` for the shell. `GET /health` returns
`{"status":"ok"}` after startup initialises the database. Stop with Ctrl+C.
The health response establishes application availability, not narration readiness.

Configuration is read from environment variables. `.env.example` documents them;
the application does **not** automatically load `.env` files:

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHAPTERCAST_HOST` | `127.0.0.1` | Loopback bind address; non-loopback values are rejected. |
| `CHAPTERCAST_PORT` | `8000` | Local TCP port, 1–65535. |
| `CHAPTERCAST_DATA_DIR` | `.runtime` | Private data directory, relative to the working directory or absolute. |
| `CHAPTERCAST_INFERENCE_THREADS` | `4` | CPU inference threads, restricted to 1–4; one interop thread. |
| `CHAPTERCAST_TRUSTED_HOSTS` | empty | Additional exact request hostnames configured privately for approved hosting; does not change loopback binding. |

Startup creates `metadata.sqlite3`, `uploads/`, `models/` and `audio/` beneath the
data directory. Schema version 3 uses SQLite foreign keys, constrained job
states/output formats, chunk checkpoints and chapter/job links for shared cache
results. Version 2 gains these links without changing existing jobs. Version 1 migrates transactionally:
imports and legacy output records are retained; old queued/running jobs become
failed with `legacy_job_not_resumable` because they have no content/settings
snapshot. Legacy outputs have no validation manifest and are not served. A newer
schema version fails startup rather than being overwritten.

Keep private content, credentials, models, generated audio, browser evidence and
logs in ignored `.runtime/` or `.evidence/` paths. If you override the data
directory, keep it outside Git or add a local ignore rule before using it. Do not
commit real chapter contents or device/host/authentication details. The tests use
only original, labelled synthetic text, PDF, EPUB and HTML fixtures.

See [private desktop deployment](docs/DEPLOYMENT.md) for issue #8 preparation,
controller-only activation, a dedicated unused Serve HTTPS port, verification,
rollback and phone onboarding. These development commands do not configure
Serve, Funnel or any live service. Model setup is documented below. Use content you are
entitled to process; this application does not redistribute imported works.

## Chapter import (issue #2)

### Listen to a Notion page

In Notion, use **Share → Copy link** on a page that has access to your
ChapterCast connection. Use the workspace link with the page ID. Paste it
into **Listen** and tap **Create audio**. Choose **Voice** beside the link
field to change narration voice or speed, or hear a sample.
Stay on that screen for progress and **Play**, or return later and find the
chapter in your library. Play and pause, skip 15 seconds or drag the timeline.
Use **Playback options** to change speed or streaming format. Choose
**Download** in the library or player to save an M4A for offline listening.

The desktop needs a [one-time read-only Notion connection](docs/DEPLOYMENT.md#connect-notion).
ChapterCast reads the page’s prose, headings, lists, quotes, callouts, toggles and
simple tables in order, including supported nested blocks. Media, code blocks,
linked databases and separate subpages are skipped. A page up to 100,000
characters can be narrated as one chapter, subject to the normal generation
limits. Submitting the same unchanged page and voice settings reuses its
existing audio if available.

### Other import sources

Use the **Import** tab in the browser shell. Paste text, upload a PDF, UTF-8 TXT
or EPUB file or enter a public AO3 or FanFiction.net link. EPUB upload first lists
chapters in spine reading order; select one and press **Import selected chapter**.
Only that chapter is saved. Imported metadata appears in the persistent, paginated **Library**, including
after reload or server restart.
For pasted text, **Save draft** keeps a copy of the title, text and notes setting
in this browser. Save again after editing to update that copy. When another tab
saves a draft, **Load latest draft** appears in a blank or unchanged editor.
When both tabs have changes, review the saved version in a new tab or explicitly
replace it. Importing or discarding clears the version this tab saved or loaded without
removing a newer copy from another tab. File selections and chapter links stay
in the editor until the tab closes or reloads.
For these other sources, **Generate audio** submits an imported chapter using
the voice and speed selected under **Voice & narration settings**.

Blank lines preserve text paragraph boundaries; single line breaks remain within
paragraphs. HTML block elements become paragraphs and `<br>` becomes a line break.
FFN extraction reads only `#storytext`, excluding site navigation and inactive
content. EPUB extraction reads the selected XHTML body, excluding navigation and
inactive content. No embedded scripts, resources or links are executed or fetched.

**Exclude recognised author notes** removes paragraphs starting `A/N:` or
`Author's Note:` (including a curly apostrophe), plus EPUB elements explicitly
marked as footnotes, endnotes, rearnotes or annotations. It is a conservative
label-based filter: unlabelled notes and continuation paragraphs remain. Check or
edit your source if more precise exclusion is needed. Headings and story paragraph
boundaries are retained; this does not attempt to infer where unlabelled prose ends.

Limits are fixed to keep import bounded:

| Input | Limit |
| --- | --- |
| Normalised chapter text / TXT upload | 1 MiB UTF-8 |
| Pasted JSON request envelope | 2 MiB |
| PDF or EPUB upload | 10 MiB |
| Extracted PDF text | 1 MiB UTF-8, 12 seconds to extract |
| EPUB archive | 512 members, 32 MiB total expanded, 10 MiB per member, 200:1 ratio |
| EPUB metadata or individual XHTML chapter | 2 MiB |
| AO3 or FanFiction.net response | 2 MiB HTML, 20 seconds total, 3 redirects |

PDF import uses the local Poppler `pdftotext` and `pdfimages` executables.
Install Poppler on the ChapterCast host (`poppler-utils` on Debian or Ubuntu).
ChapterCast saves only selectable text in page order. If a page contains images
but has no selectable text, use text recognition (OCR) first. Blank pages are
skipped.

EPUB supports unencrypted ZIP stored/deflated members and local XHTML spine
chapters (EPUB 2/3). Duplicate/unsafe member paths, symlinks, encryption, bad CRCs,
missing metadata/spine references, malformed XHTML and XML entities are rejected.
Members are validated without filesystem extraction. Navigation and non-linear
spine items are not offered as chapters. Unsupported spine formats fail explicitly.

Supported URL hosts are `fanfiction.net`, `www.fanfiction.net` and
`m.fanfiction.net`, using HTTPS on port 443 and `/s/<story>/<chapter>[/<slug>]`.
Story and chapter numbers must be positive; slugs use letters, digits, hyphens or
underscores. Queries, credentials, fragments, other hosts and other URL types are
rejected. Each redirect passes the same validation and fresh public-only DNS
checks. The TLS connection pins the checked numeric address while validating the
provider hostname, avoiding a second DNS lookup or environment proxies. Mixed public
and non-public answers, private/reserved addresses and IPv6 transition addresses
are rejected. DNS waits are capped at 3 seconds, with at most two outstanding
resolver calls; socket operations and an overall deadline bound the network fetch.

AO3 accepts public HTTPS links on `archiveofourown.org` or
`www.archiveofourown.org` for `/works/<work>`,
`/works/<work>/chapters/<chapter>`, or `/chapters/<chapter>`. A work link
imports its first chapter. For another chapter, open it on AO3 and copy that
chapter's link. ChapterCast extracts the chapter text and any displayed author
notes. Selecting **Skip author notes** excludes them. Summaries, tags and
comments are excluded. For a work with an adult-content warning, confirm on AO3
first and copy the resulting link containing `view_adult=true`. ChapterCast
imports public pages without signing in or sending cookies.

Blocked or unavailable pages produce an explicit error. You can paste the
chapter text or upload a file instead. The fixture tests verify parsing and
transport behaviour. Live provider availability can vary.

Import routes:

- `POST /api/import/text`: JSON `text`, optional `title`, `exclude_notes`.
- `POST /api/import/upload`: browser uploads send one line of JSON metadata
  (`filename`, optional `title` and `exclude_notes`) followed by the file bytes,
  with content type `application/vnd.chaptercast.upload`.
  Existing clients can still send raw bytes to `/api/import/upload?filename=original.txt`
  with optional `title` and `exclude_notes=true` query parameters. Use `.pdf` for raw PDF bytes
  or `.epub` for raw EPUB bytes. For EPUB,
  the response contains an upload identifier and chapter choices.
- `POST /api/import/epub`: JSON `upload_id`, `chapter_id`, optional `title`,
  `exclude_notes`.
- `POST /api/import/url`: JSON `url`, optional `title`, `exclude_notes`.
- `POST /api/import/notion`: JSON `url`, optional `voice` and `speed`. Returns
  HTTP 202 with the imported chapter and queued or reused job.

Other successful imports return metadata only, with HTTP 201. EPUB selection returns
HTTP 200 before import. Errors return a stable `code` and a readable `message`
without echoing submitted text. Normalised text and EPUB uploads use random names
under the private data directory's `uploads/`; they are not served as static files.
Original EPUB uploads remain local for subsequent chapter selection. Failed text
saves roll back and remove the text file. FFN source HTML is never persisted.
No imported content is published by these routes.

## Durable queue (issue #3)

Submit an imported chapter with `POST /api/jobs`, for example:

```json
{"chapter_id": 1, "voice": "bf_emma", "speed": 1.0, "formats": ["opus", "m4a"]}
```

The API returns HTTP 202 with a persisted job identifier. Poll `GET /api/jobs/{id}`
for status, completed/total chunks, progress and output metadata. States are
`queued`, `running`, `completed`, `failed` and `cancelled`. Progress measures chunk
synthesis; it may reach 1 while encoding/validation is still running. Only
`completed` makes outputs available. `POST /api/jobs/{id}/cancel` cancels queued
or running work; completed/failed/cancelled jobs are terminal. A new submission
can create a fresh job after failure/cancellation. No request, browser connection
or page owns the worker, so disconnecting does not cancel a submitted job.

Supported voice identifiers are `bf_emma` (default), `bf_isabella`, `bm_george` and
`bm_lewis`; speed is 0.5–2.0. Formats may contain Opus, M4A or both (default).
Canonical cache keys cover normalised content, voice, speed, requested formats,
chunking and pipeline version. Matching queued/running/completed submissions
reuse the existing job, including submissions from another identical import.
Cancelled/failed jobs are not reused. Missing or changed completed files invalidate
the cache. Queue settings and every chunk's original text are snapshotted in
SQLite, so recovery does not reread a changed upload.

One server-owned thread holds an OS process lock in `worker.lock` for its entire
lifetime. A second app using the same local data directory can submit and poll,
but cannot claim work. The lock has no expiry; process death releases it. Restart
requeues interrupted running jobs, verifies completed WAV checkpoints against
their stored hashes, removes partial/uncommitted files and resumes only missing
or damaged chunks. Intact completed chunks are not synthesised again. Graceful
shutdown requeues interrupted work with checkpoints intact. This requires a
local filesystem with SQLite transactions, POSIX locks and atomic directory
rename; network/shared multi-host storage is unsupported.

Chunks prefer English sentence/paragraph boundaries, recognise a small set of
common abbreviations and preserve every character of normalised text in order.
Long sentences split at whitespace, then at a character boundary for long tokens.
This is a conservative heuristic, not a full linguistic parser.

The worker independently validates mono PCM16 chunks. Every requested final
format must have the expected container/codec, positive duration covering the
ordered chunks, bounded bytes and a successful full FFmpeg decode. All output
files are flushed and renamed together into a private ready directory, then all
metadata and the completed state commit in one SQLite transaction. Cancellation
competes with that same transaction. Files from a crash before commit remain
invisible and are reclaimed on recovery. Downloads at
`GET /api/jobs/{id}/outputs/{opus|m4a}` require completed state and intact hashes;
private work directories and uploads are never static routes.

Generation admission and execution limits are fixed:

| Limit | Value |
| --- | --- |
| Submission JSON | 8 KiB |
| Normalised text | 100,000 characters, within the import's 1 MiB UTF-8 limit |
| Chunk size/count | 1,000 characters / 256 chunks |
| Active jobs | 4 (including cancelled work still settling) |
| Persisted job history | 100 jobs |
| Generation artifacts | 256 MiB per job, 2 GiB aggregate reservation/accounting |
| Individual PCM chunk | 8 MiB, at most 300 seconds |
| Complete audio | At most 3,600 seconds |
| Worker attempt | 1,800 seconds, checked between operations and by the adapter |
| Validation subprocess | 30 seconds probe / 60 seconds full decode per format |

Active jobs reserve their complete artifact allowance; terminal jobs retain their
actual artifact accounting. Four maximum active job reservations total 1 GiB.
One hour of mono 24 kHz PCM16 checkpoints requires 172,800,000 bytes before WAV
headers; nominal 32 kbps Opus plus 48 kbps AAC adds roughly 36,000,000 bytes.
The 256 MiB job budget accommodates these checkpoints and outputs with room for
container overhead and bounded temporary work. Cancellation does not release a
live worker's reservation before it settles. These are generation quotas, not
quotas on import uploads or model downloads. No automatic deletion of private library data is
implemented; a full history requires deliberate local maintenance while stopped.

`GET /api/jobs/worker` reports `backend_ready` and `worker_owned`. The default
application enables real narration only when the optional TTS dependencies,
FFmpeg/ffprobe, pinned model provenance and all model/voice hashes are present.
Otherwise jobs remain queued and the preview route returns `backend_unavailable`.
`backend_ready` means setup was verified, not that any particular job succeeded.

## Local narration and export (issue #4)

On the computer running ChapterCast, open **Activity → Set up narration**.
ChapterCast shows the CPU, memory and available disk space, plus supported GPU
information, and recommends a model. Choose **Install Kokoro** or **Install
Piper**. ChapterCast downloads verified assets, installs any missing Python
dependencies in its private model directory, and generates a test sample before
enabling narration. The server keeps running while setup completes. To install a
second model or change the default, open **Default voice → Manage models**.

- **Kokoro** offers four UK English voices and is recommended with at least
  8 GiB of RAM and four logical CPUs. Its model files take about 315 MiB.
- **Piper** offers one Northern English voice and needs less memory and storage.
  Its model files take about 61 MiB. [Piper model card](https://huggingface.co/rhasspy/piper-voices/blob/5512791644e2148e4be301d4c7fc2a4bf51a5057/en/en_GB/northern_english_male/medium/MODEL_CARD)

Both models run on the CPU and use FFmpeg and ffprobe for local audio export.
If FFmpeg is missing, setup explains the prerequisite. Installing models is
available from the server’s localhost address. Playback works on approved
clients as before.

### Manual Kokoro setup

Install in the existing project `.venv`, with Python 3.11 or 3.12:

```sh
export UV_CACHE_DIR="$PWD/.runtime/uv-cache"
export UV_PYTHON_DOWNLOADS=never
uv sync --locked --extra dev --extra tts --python 3.11
HF_HOME="$PWD/.runtime/models/hub" HF_HUB_DISABLE_XET=1 uv run --locked --extra tts chaptercast-models
uv run --locked --extra tts chaptercast
```

Use the existing absolute uv executable if it is absent from PATH. Installation
requires PyPI, the official PyTorch CPU index and the spaCy GitHub release;
explicit model setup requires Hugging Face. Cached runs can set `UV_OFFLINE=1`
to prevent uv from revalidating remote dependency metadata. Keep `--extra tts`
on narration commands. The standard unit/API test command remains
`uv run --extra dev pytest -q`; it needs neither models nor the TTS extra.

The TTS extra pins Kokoro 0.9.4, Misaki 0.9.4, PyTorch 2.6.0 and Transformers
4.51.3, with the spaCy `en_core_web_sm` 3.8.0 model. Linux/Windows use the explicit
CPU PyTorch index rather than CUDA wheels. Misaki includes an espeak-ng library;
no system espeak installation or GPU runtime is needed. Setup downloads only
`config.json`, Kokoro v1.0 weights and four British voices from
[hexgrad/Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M/tree/f3ff3571791e39611d31c381e3a41a3af07b4987),
revision `f3ff3571791e39611d31c381e3a41a3af07b4987`. Source, revision, package
versions, sizes and SHA256 hashes are recorded privately in
`.runtime/models/provenance.json`. Set up again if files are damaged. No model
or voice is tracked in Git. Generation uses these local files with Hugging Face
and Transformers offline; the browser never downloads a model.

The British preview defaults to `bf_emma`. Choose another supported British voice
or speed 0.5–2.0, then generate the original labelled sample. The preview uses the
same durable queue, limits, checkpoints and output validation as chapters:
`POST /api/jobs/preview` accepts optional `voice`, `speed`, `formats` and returns
HTTP 202 with a job. Poll/download/cancel with the existing job routes. Repeated
previews reuse one private sample chapter and the normal settings/content cache.
The browser can play the short preview and play/download completed chapter exports
through its persistent library and chapter player.

One reusable spawned process performs inference on CPU, with at most four
inference threads and one interop thread. The parent checks cancellation and
job deadlines every 50 ms while a model call is in flight. Cancellation/shutdown
terminates that child, removes the partial WAV and keeps already committed
checkpoints. A later attempt starts a fresh child and resumes missing chunks.
Model load/synthesis and each encoding operation have a 120-second deadline,
in addition to the queue's 1,800-second attempt limit. No hardware settings change.

Every Kokoro yield for each input chunk is written as mono 24 kHz PCM16, in
order. The adapter checks that all non-whitespace input characters occur in the
yielded graphemes, in order; skipped/truncated text, empty or nonfinite audio,
oversized or overlong chunks fail without publishing. This structural coverage
check does not assess pronunciation or replace listening. Text interpreted by
Kokoro as markup may fail that strict coverage check; use plain narration text.
The rendering identity has changed from `queue-v1`, so synthetic/stale jobs cannot
be live narration cache hits. Older unfinished jobs fail with `generation_failed`
on an unsupported pipeline; resubmit them with current settings.

FFmpeg's concat demuxer reads the ordered WAV checkpoints. There is no second
full-length PCM file. A small temporary path manifest and all requested encoded
files share the remaining `max_bytes` budget; output is streamed from FFmpeg in
bounded blocks and checked **before** each disk write. Failure/cancellation
kills FFmpeg and removes the manifest and outputs. Opus uses mono `libopus` at
32 kbps with CBR; M4A uses mono AAC at nominal 48 kbps. M4A has an early `moov`
and one-second MP4 fragments so it can be streamed without a seekable second
copy. Specific browser/player compatibility remains issue #5/#6 acceptance.

Run the opt-in real acceptance harness after model setup:

```sh
uv run --locked --extra dev --extra tts python scripts/verify_tts.py
```

It generates a British preview through the real API and a complete original
multi-paragraph chapter in both formats. It records wall time, input/chunk/yield
coverage, ffprobe duration/size/codec, full-decode duration and exact output paths
in ignored `.evidence/issue-4/acceptance.json`. It also interrupts the real adapter
during inference, verifies cancellation keeps outputs hidden, and verifies an
interrupted job resumes without regenerating its intact first checkpoint.
Generated audio and input live under a fresh ignored timestamp directory.
This is explicit local integration evidence, not CI, browser rendering,
physical-phone behaviour, controller acceptance, issue closure or deployment.


## Library and chapter player (issue #5)

The library lists imported chapters and their latest narration status. Choose
**Play** or **Resume** for the latest available audio, or **Download** to save
a copy. On narrow and short screens, use the header’s **Library** link to jump
to your chapters. With chapters in the library, **Create from Notion** opens the
composer and preserves your draft if you close it again.
Use **Search** to find a chapter title. The search field stays visible when the
library spans multiple pages, and playback continues while you search.
The voice control beside **Generate audio** lets you check or change the voice
and speed for your next recording. Your selection is remembered in this
browser. Chapters with identical titles show their import time and chapter
number, plus their source when available.
If a newer job fails or is still running, the previous completed audio
remains available. **More** opens the chapter’s generation history and lets
you create another version. **Refresh** retries a failed connection. Identical
imports retain links to a reused job across reloads.

**Activity** shows narration progress and offers **Cancel narration** for jobs
that are still running or queued.
Completion includes encoding and validation; 100% synthesis alone does not make
an output playable. Submitted work continues on the server when the browser
closes. Voice and **Narration speed** apply to new jobs. **Playback speed** changes
only the current player's rate, from 0.5× to 2×, without regenerating audio.

The player provides a position slider, 15-second back and forward controls,
format selection and complete-file downloads. On short screens, a compact
control lets you pause, resume or jump to the full player while you work.
The player prefers Opus where the
browser reports support. Select M4A if needed.
Loading, buffering and media errors are explicit. Download filenames use a short
ASCII title slug, chapter and recording numbers and narration voice, with
path and header characters removed.
Imported titles are inserted as text, never HTML. Controls wrap at narrow widths,
have visible keyboard focus and at least 44-pixel touch targets.

Position, rate, format and the last selected chapter are saved in **this browser's
local storage**, independently for each chapter/content/generation setting.
Reload restores the last open player and position without autoplay. Closing
the player keeps the position available via **Resume** in the library. Changing
chapter settings starts a distinct saved position; switching
between chapters preserves each one. Finishing resets the saved position to the
beginning. Clearing browser storage, using another browser/origin, or storage
being unavailable removes that persistence. Storage failures show a message;
positions are not synchronised to other devices.

**Streaming requires access to this server.** Download a complete Opus or M4A file
for use in a separate compatible player without server connectivity. The installed
shell saves the interface only, as described in issue #6 below. A desktop browser
at a mobile viewport does not establish Android screen-off
playback or physical-phone compatibility.

`GET /api/library?offset=0&limit=20` returns a page of chapter metadata and linked
job status/output URLs, plus the bounded job history and worker readiness. Limit
is 1–100; offset must be nonnegative. Library listings omit chapter text, source
URLs and filesystem paths. When titles match, listings can include the upload
basename. An explicit **Show opening lines** action retrieves up to 180 characters
of chapter text to help identify the copy. Schema migration backfills existing chapter/job links. Metadata and
media responses use `Cache-Control: no-store`. Completed media routes use HTTP
byte ranges for seeking and check file integrity before serving.

Local verification uses the standard `uv run --extra dev pytest -q` command.
Library/API tests cover migration, persistence, shared cache links, pagination,
private metadata, safe filenames, 206/416 range responses and damaged output
rejection. Transport fixture bytes are not proof of playable media. Real browser
checks must use actual validated audio: play both formats, seek, change rate,
reload and switch chapters to check resume, exercise import/queue/media errors,
and inspect narrow and desktop layouts. Keep browser receipts and screenshots
under ignored `.evidence/issue-5/`; controller acceptance and publication remain
separate from worker implementation.

## Installable shell and downloaded listening (issue #6)

The manifest provides standalone display and original PNG icons, including a
maskable icon. On Android, use the browser's **Install app** or **Add to Home
screen** option when offered. Installation availability depends on the browser.
Use HTTPS on private hosting when deployment is authorised in issue #8. Loopback
HTTP is useful for development service-worker checks but does not establish HTTPS
browser acceptance.

The root-scoped `/sw.js` caches only eight fixed resources: `/`, CSS, the two UI
scripts, the manifest and three icons. It fetches those resources without
credentials, original request headers or redirects. It serves a versioned shell
without growing the cache during normal use; increment `SHELL_CACHE` whenever
shell assets change. Updates activate immediately and take effect on reload.
Only caches with the `chaptercast-shell-` prefix are cleaned up. API, library,
chapter/audio, health, query-bearing, authenticated, range and mutation requests
are outside the service-worker allowlist. API/audio responses remain `no-store`.
There is no background sync, offline submission queue or mutation replay.

Offline use saves the interface only. Library updates, imports, narration,
streaming and new downloads need the server. The page shows explicit limits and a
server-unavailable message. Resume settings store chapter/job identifiers,
position, format and rate locally; they do not store chapter text, tokens or
audio. A browser may evict the shell or local settings.

**Download M4A** or **Download OPUS** retrieves the existing completed, validated
file with a safe attachment filename, content length and audio MIME type. Wait
for the download to finish and open it from your device's Downloads in a separate
audio player. M4A is offered for broad compatibility; Opus requires a player that
supports it. The saved file is independent of the server and the browser shell.
Streaming or a buffered tab does not establish a completed offline download.
Android external-player opening and physical Fold screen-off playback still
require device qualification.

Where Media Session is available, play, pause, stop, relative seek and seek-to
handlers control the current chapter or voice preview. Metadata, playback state,
position and rate follow the active audio element. Unsupported actions are
ignored individually; ordinary browser controls remain available. OS/lock-screen
control availability and screen-off continuity depend on the device/browser.
See the [Media Session API documentation](https://developer.mozilla.org/en-US/docs/Web/API/MediaSession)
and [service-worker documentation](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers).

`uv run --extra dev pytest -q` includes shell transport checks. With Node installed,
it also runs isolated service-worker cache-boundary and Media Session contract
checks through `node --test tests/js/pwa.test.cjs`; without Node that contract test
is explicitly skipped. Unit fixtures cannot establish real media, HTTPS browser,
installation or physical-device acceptance. Keep native browser receipts,
completed-download decode results and any temporary loopback certificate under
ignored `.evidence/issue-6/`; never change global TLS trust to qualify the shell.

## Safety and release qualification (issue #7)

See [local operating instructions](docs/OPERATIONS.md) for start/stop, readiness,
import/listening, backup, queue recovery, quotas, request guards and private-host
configuration. See [dependencies and licences](docs/DEPENDENCIES.md) for the
locked package inventory, model sources and GPL/LGPL components. ChapterCast's
MIT source licence does not relicense those dependencies or imported content.

Host headers are restricted to loopback names by default. Browser writes must
be same-origin; foreign/null Origin and cross-site/same-site Fetch Metadata are
rejected before import or queue mutation. Frames are denied. Native headerless
local clients remain supported. There is no application authentication; private
hosting access controls and service activation remain the controller's issue #8.

The standard test command is `uv run --extra dev pytest -q`. Boundary coverage
includes streamed request limits, UTF-8 byte accounting, hostile archive totals,
encryption/compression, SSRF/redirect/TLS/deadline checks, process crash recovery,
atomic publication and private API/cache boundaries. `scripts/audit_public.py`
is a read-only tracked-history/current-file tripwire, supplemented by manual
review for copyright and unrecognised secrets. Keep its findings private.

The opt-in `scripts/verify_release.py` reuses source-bound original full-chapter
evidence, generates a fresh real CPU preview, verifies both compact formats and
complete downloads/ranges, then decodes saved files after application shutdown.
All results remain ignored. Native browser, HTTPS, installation, physical-phone
and screen-off evidence are separate gates. Local worker evidence and an
independent exact-candidate review do not publish, activate or close this issue.
