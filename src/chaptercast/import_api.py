"""Private import endpoints. JSON errors never echo submitted story content."""

import json
from hashlib import sha256
from pathlib import Path
import re
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from chaptercast import ao3, ffn, notion, notion_auth
from chaptercast.database import connect, insert_chapter
from chaptercast.imports import (
    Chapter, ImportFailure, MAX_TEXT_BYTES, MAX_UPLOAD_BYTES,
    decode_text, epub_chapter, read_epub, text_chapter,
)
from chaptercast.jobs import GenerationSettings, JobFailure, narration_chunks
from chaptercast.pdf_import import pdf_chapter

router = APIRouter(prefix="/api/import")
UPLOAD_MEDIA_TYPE = "application/vnd.chaptercast.upload"
UPLOAD_METADATA_BYTES = 8192


async def body(request: Request, limit: int) -> bytes:
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > limit:
            raise ImportFailure("too_large", "Input exceeds the import size limit.", 413)
        data.extend(chunk)
    return bytes(data)


async def payload(request: Request, limit: int = MAX_TEXT_BYTES * 2) -> dict:
    raw = await body(request, limit)
    try:
        value = json.loads(raw)
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise ImportFailure("invalid_input", "Request must contain valid JSON.") from exc
    if not isinstance(value, dict):
        raise ImportFailure("invalid_input", "Request must be a JSON object.")
    return value


def field(data: dict, name: str, default=None) -> str:
    value = data.get(name, default)
    if not isinstance(value, str):
        raise ImportFailure("invalid_input", f"{name} must be text.")
    return value


def options(data: dict) -> tuple[str | None, bool]:
    title = data.get("title")
    if title is not None and (not isinstance(title, str) or not 1 <= len(title.strip()) <= 200 or any(ord(c) < 32 for c in title)):
        raise ImportFailure("invalid_input", "Title must contain 1–200 printable characters.")
    if title is not None:
        try:
            title.encode("utf-8")
        except UnicodeError as exc:
            raise ImportFailure("invalid_input", "Title contains invalid Unicode.") from exc
    exclude = data.get("exclude_notes", False)
    if not isinstance(exclude, bool):
        raise ImportFailure("invalid_input", "exclude_notes must be true or false.")
    return title.strip() if title else None, exclude


def private_write(path: Path, content: bytes):
    with path.open("xb") as stream:
        path.chmod(0o600)
        stream.write(content)

def upload_basename(filename: str) -> str:
    basename = filename.replace("\\", "/").rsplit("/", 1)[-1]
    return "".join(character for character in basename if character.isprintable()).strip()


def replay_import(db, key: str, request_hash: str) -> dict | None:
    receipt = db.execute(
        "SELECT request_hash, response_json FROM import_receipts WHERE request_key = ?", (key,),
    ).fetchone()
    if receipt is None:
        return None
    stored_hash, response = receipt
    if stored_hash != request_hash:
        raise ImportFailure("import_request_changed", "This retry differs from the original import. Submit the changed draft as a new import.", 409)
    saved = json.loads(response)
    if saved["status"] == "removed":
        raise ImportFailure("import_removed", "This chapter was removed from the Library. Start a new import to add it again.", 410)
    return saved


def import_once(request: Request, prepare, *, title: str | None, details: tuple, upload: bytes = b"",
                source_filename: str | None = None, epub_upload_id: str | None = None) -> dict:
    """Persist an import and its retry receipt in the same SQLite transaction."""
    root = request.app.state.settings.data_dir
    database = root / "metadata.sqlite3"
    key = request.headers.get("Idempotency-Key")
    if key is not None:
        if not re.fullmatch(r"[a-f0-9]{32}", key):
            raise ImportFailure("invalid_import_key", "The import retry identifier is invalid.")
        fingerprint = sha256(json.dumps((request.url.path, title, *details), separators=(",", ":")).encode())
        fingerprint.update(b"\0")
        fingerprint.update(upload)
        request_hash = fingerprint.hexdigest()
        with connect(database) as db:
            previous = replay_import(db, key, request_hash)
        if previous is not None:
            return previous

    # Remote fetches and file parsing run before acquiring SQLite's write lock.
    prepared, source_url = prepare()
    chapter = prepared if isinstance(prepared, Chapter) else None
    if chapter and request.headers.get("X-ChapterCast-Import-For-Narration") == "1":
        try:
            narration_chunks(chapter.text, request.app.state.jobs.limits)
        except JobFailure as error:
            raise ImportFailure("narration_too_large", error.message, error.status) from error
    identifier = uuid4().hex
    relative = Path("uploads") / f"{identifier}{'.txt' if chapter else '.epub'}"
    path = root / relative
    try:
        with connect(database) as db:
            if key is not None:
                db.execute("BEGIN IMMEDIATE")
                previous = replay_import(db, key, request_hash)
                if previous is not None:
                    return previous
            if chapter is None:
                private_write(path, upload)
                if source_filename:
                    db.execute("INSERT INTO epub_upload_sources (upload_id, filename) VALUES (?, ?)",
                               (identifier, source_filename))
                response = {"upload_id": identifier, "chapters": [{"id": item.id, "title": item.title} for item in prepared], "status": "select_chapter"}
            else:
                private_write(path, chapter.text.encode("utf-8"))
                display_title = title or chapter.title
                if epub_upload_id is not None:
                    saved = db.execute("SELECT filename FROM epub_upload_sources WHERE upload_id=?", (epub_upload_id,)).fetchone()
                    source_filename = saved[0] if saved else None
                chapter_id = insert_chapter(db, display_title, relative.as_posix(), source_url, source_filename)
                response = {"id": chapter_id, "title": display_title, "paragraphs": chapter.paragraphs,
                            "characters": len(chapter.text), "status": "imported"}
            if key is not None:
                db.execute("INSERT INTO import_receipts (request_key, request_hash, response_json) VALUES (?, ?, ?)",
                           (key, request_hash, json.dumps(response)))
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return response


@router.post("/receipts")
async def recover_import_receipts(request: Request):
    data = await payload(request, 8192)
    keys = data.get("keys")
    if not isinstance(keys, list) or not 1 <= len(keys) <= 100 or any(
        not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{32}", key) for key in keys
    ):
        raise ImportFailure("invalid_import_keys", "The import receipt identifiers are invalid.")

    def confirmed_chapters():
        database = request.app.state.settings.data_dir / "metadata.sqlite3"
        chapters = []
        with connect(database) as db:
            for key in dict.fromkeys(keys):
                row = db.execute("SELECT response_json FROM import_receipts WHERE request_key = ?", (key,)).fetchone()
                if row is None:
                    continue
                saved = json.loads(row[0])
                if saved["status"] == "imported":
                    chapters.append({"key": key, "id": saved["id"], "title": saved["title"]})
        return {"chapters": chapters}

    return await run_in_threadpool(confirmed_chapters)


@router.post("/text", status_code=201)
async def import_text(request: Request):
    data = await payload(request)
    title, exclude = options(data)
    text = field(data, "text")
    return await run_in_threadpool(import_once, request, lambda: (text_chapter(text, exclude), None),
                                   title=title, details=(exclude, text))


@router.post("/upload")
async def import_upload(request: Request):
    media_type = request.headers.get("content-type", "").partition(";")[0].lower()
    if media_type == UPLOAD_MEDIA_TYPE:
        # The browser prefixes the file with one line of JSON. Keep private
        # filenames and chapter titles out of the HTTP access log.
        raw = await body(request, MAX_UPLOAD_BYTES + UPLOAD_METADATA_BYTES + 1)
        metadata, separator, data = raw.partition(b"\n")
        try:
            if not separator or len(metadata) > UPLOAD_METADATA_BYTES:
                raise ValueError("Invalid upload metadata length")
            fields = json.loads(metadata)
            if not isinstance(fields, dict):
                raise ValueError("Invalid upload metadata")
        except (ValueError, UnicodeError, RecursionError) as exc:
            raise ImportFailure("invalid_input", "Upload metadata must contain valid JSON.") from exc
    else:
        # Preserve compatibility with raw uploads from API clients.
        fields = {"filename": request.query_params.get("filename", ""), "title": request.query_params.get("title"),
                  "exclude_notes": request.query_params.get("exclude_notes", "false") == "true"}
        data = None
    filename = field(fields, "filename")
    basename = upload_basename(filename)
    extension = Path(basename).suffix.lower()
    if extension not in {".txt", ".epub", ".pdf"}:
        raise ImportFailure("unsupported_file", "Upload a PDF, UTF-8 TXT or EPUB file.")
    limit = MAX_TEXT_BYTES if extension == ".txt" else MAX_UPLOAD_BYTES
    if data is None:
        data = await body(request, limit)
    elif len(data) > limit:
        raise ImportFailure("too_large", "Input exceeds the import size limit.", 413)
    title, exclude = options(fields)
    def prepare():
        if extension == ".txt":
            return text_chapter(decode_text(data), exclude), None
        if extension == ".pdf":
            return pdf_chapter(data, basename, exclude), None
        return read_epub(data), None

    response = await run_in_threadpool(import_once, request, prepare, title=title,
                                       details=(filename, exclude), upload=data, source_filename=basename[:200])
    return JSONResponse(response, status_code=200 if extension == ".epub" else 201)


@router.post("/epub", status_code=201)
async def import_epub(request: Request):
    data = await payload(request)
    title, exclude = options(data)
    upload_id = field(data, "upload_id")
    if not re.fullmatch(r"[a-f0-9]{32}", upload_id):
        raise ImportFailure("invalid_input", "Invalid EPUB upload identifier.")
    path = request.app.state.settings.data_dir / "uploads" / f"{upload_id}.epub"
    chapter_id = field(data, "chapter_id")

    def select():
        try:
            with path.open("rb") as stream:
                chapters = read_epub(stream.read(MAX_UPLOAD_BYTES + 1))
        except FileNotFoundError:
            raise ImportFailure("missing_upload", "EPUB upload is no longer available. Upload it again.", 404) from None
        selected = next((c for c in chapters if c.id == chapter_id), None)
        if selected is None:
            raise ImportFailure("invalid_chapter", "Select a chapter from this EPUB's reading order.")
        return epub_chapter(selected, exclude), None

    return await run_in_threadpool(import_once, request, select, title=title,
                                   details=(upload_id, chapter_id, exclude), epub_upload_id=upload_id)


@router.post("/url", status_code=201)
async def import_url(request: Request):
    data = await payload(request)
    title, exclude = options(data)
    url = field(data, "url")
    try:
        host = urlsplit(url).hostname
    except ValueError:
        host = None
    if host in ao3.HOSTS:
        fetch_chapter = ao3.fetch_chapter
    elif host in ffn.HOSTS:
        fetch_chapter = ffn.fetch_chapter
    else:
        raise ImportFailure("unsupported_url", "Use a public HTTPS AO3 or FanFiction.net chapter link.")
    return await run_in_threadpool(import_once, request, lambda: fetch_chapter(url, exclude),
                                   title=title, details=(url, exclude))


@router.post("/notion", status_code=202)
async def narrate_notion(request: Request):
    data = await payload(request, 8192)
    identifier = notion.page_id(field(data, "url").strip())
    app = request.app.state
    try:
        default_voice = next(iter(app.worker.voice_ids), "bf_emma")
        settings = GenerationSettings(voice=data.get("voice", default_voice), speed=data.get("speed", 1.0))
    except TypeError as exc:
        raise JobFailure("invalid_settings", "Select a supported voice and narration speed.") from exc

    def submit_notion():
        connection = notion_auth.owner(request) if app.settings.notion_origin else None
        if not connection:
            token = notion.read_token(app.settings.data_dir / "notion-token")
        if settings.voice not in app.worker.voice_ids:
            raise JobFailure("backend_unavailable", "Set up the model for this voice in ChapterCast first.", 503)
        limit = app.jobs.limits.max_characters
        chapter = (connection.chapter(identifier, limit) if connection
                   else notion.NotionPage(token, limit).chapter(identifier))
        return app.jobs.enqueue_snapshot(chapter, f"https://www.notion.so/{identifier.hex}", settings)

    return await run_in_threadpool(submit_notion)


@router.post("/notion/search")
async def find_notion_pages(request: Request):
    data = await payload(request, 8192)
    query = field(data, "query", "").strip()
    cursor = field(data, "cursor", "")
    cursor_limit = 2048 if request.app.state.settings.notion_origin else 256
    if len(query) > 200 or len(cursor) > cursor_limit or set(data) - {"query", "cursor"}:
        raise ImportFailure("invalid_input", "Search by page title using up to 200 characters.")
    app = request.app.state

    def search():
        if app.settings.notion_origin:
            return notion_auth.owner(request).search(query, cursor)
        token = notion.read_token(app.settings.data_dir / "notion-token")
        return notion.NotionPage(token, app.jobs.limits.max_characters).search(query, cursor)

    return await run_in_threadpool(search)


@router.get("/notion/status")
def notion_status(request: Request):
    """Report local configuration only. A search verifies actual access."""
    if request.app.state.settings.notion_origin:
        connection = request.app.state.notion
        allowed = connection.allowed(request)
        return {"configured": allowed and connection.connected(), "oauth": allowed}
    try:
        notion.read_token(request.app.state.settings.data_dir / "notion-token")
    except ImportFailure:
        return {"configured": False}
    return {"configured": True}


@router.post("/selection", status_code=202)
async def narrate_selection(request: Request):
    """Save and queue user-supplied text in one transaction, without fetching links."""
    data = await payload(request)
    if set(data) - {"title", "text", "voice"}:
        raise ImportFailure("invalid_input", "Send a title, text and voice.")
    title, _ = options(data)
    text = field(data, "text")
    app = request.app.state
    voice = field(data, "voice", next(iter(app.worker.voice_ids), "bf_emma"))
    if voice not in app.worker.voice_ids:
        raise JobFailure("backend_unavailable", "Set up the model for this voice in ChapterCast first.", 503)

    def submit_selection():
        chapter = text_chapter(text, title=title or "Shared text")
        return app.jobs.enqueue_snapshot(chapter, None, GenerationSettings(voice=voice))

    return await run_in_threadpool(submit_selection)
