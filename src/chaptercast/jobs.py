"""Transactional queue operations. Stored content and paths stay private."""

from dataclasses import asdict, dataclass
from functools import lru_cache
import hashlib
import json
import logging
import math
import os
from pathlib import Path
import sqlite3
import shutil
from unicodedata import combining, normalize
from uuid import uuid4

from chaptercast.chunks import split_chunks
from chaptercast.database import connect, insert_chapter
from chaptercast.imports import Chapter, ImportFailure, MAX_TEXT_BYTES, text_chapter

log = logging.getLogger(__name__)

PIPELINE_VERSION = "kokoro-0.9.4:82m-f3ff3571791e39611d31c381e3a41a3af07b4987:misaki-0.9.4:spacy-sm-3.8.0:pcm16-24k:opus32-cbr:aac48-fragmented:v2"
CHUNK_CHARACTERS = 1000
ACTIVITY_LIMIT = 100
PREVIEW_TEXT = "This is an original ChapterCast British voice preview. The rain has stopped, and the garden gate is open. Take your time; the next chapter is waiting."
KOKORO_VOICES = {"bf_emma": "Emma", "bf_isabella": "Isabella", "bm_george": "George", "bm_lewis": "Lewis"}
PIPER_VOICE = "piper_northern"
VOICE_NAMES = {**KOKORO_VOICES, PIPER_VOICE: "Northern English"}
PIPER_PIPELINE = "piper-1.8.0:northern-5512791644e2148e4be301d4c7fc2a4bf51a5057:pcm16:opus32-cbr:aac48-fragmented:v1"


def voice_pipeline(voice):
    return PIPER_PIPELINE if voice == PIPER_VOICE else PIPELINE_VERSION


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def searchable_title(title: str) -> str:
    return "".join(character for character in normalize("NFD", title.casefold()) if not combining(character))


def chapter_identity(row: sqlite3.Row) -> dict:
    identity = {"same_title": True, "created_at": row["chapter_created_at"]}
    if row["source_filename"]:
        identity["source_filename"] = row["source_filename"]
    source = row["source_url"] or ""
    if source.startswith("https://www.notion.so/"):
        identity["source_label"] = "Notion"
    elif source.startswith("https://www.fanfiction.net/"):
        identity["source_label"] = "FanFiction.net"
    return identity


class JobFailure(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


@dataclass(frozen=True)
class Limits:
    max_characters: int = 100_000
    max_chunks: int = 256
    max_active: int = 4
    max_jobs: int = 100
    job_bytes: int = 256 * 1024 * 1024
    storage_bytes: int = 2 * 1024 * 1024 * 1024
    chunk_bytes: int = 8 * 1024 * 1024
    job_seconds: float = 1800


def narration_chunks(text: str, limits: Limits, *, saved: bool = False) -> list[str]:
    recovery = "Split it into shorter parts and import each part separately."
    if saved:
        recovery = "Download the saved text, split it into shorter parts and import each part separately."
    if len(text) > limits.max_characters:
        excess = len(text) - limits.max_characters
        unit = "character" if excess == 1 else "characters"
        limit = f"The {limits.max_characters:,}-character narration limit applies after preparing the text."
        if saved:
            message = f"{recovery} This chapter is {excess:,} {unit} over the limit. {limit}"
        else:
            message = (f"Shorten this chapter by {excess:,} {unit} or split it into shorter parts. "
                       f"{limit} You can import each part separately.")
        raise JobFailure("too_large", message, 413)
    chunks = split_chunks(text, CHUNK_CHARACTERS)
    if len(chunks) > limits.max_chunks:
        raise JobFailure("too_large", "This chapter needs too many narration sections. " + recovery, 413)
    return chunks


def read_chapter_bytes(path: Path) -> bytes:
    try:
        with path.open("rb") as stream:
            return stream.read(MAX_TEXT_BYTES + 1)
    except OSError as exc:
        raise JobFailure("missing_text", "Chapter text is unavailable or invalid.") from exc


def read_chapter_text(path: Path) -> str:
    try:
        return text_chapter(read_chapter_bytes(path).decode("utf-8"), reject_html=False).text
    except UnicodeError as exc:
        raise JobFailure("missing_text", "Chapter text is unavailable or invalid.") from exc


@lru_cache(maxsize=512)
def saved_narration_problem(path: Path, revision: tuple[int, int, int], limits: Limits) -> tuple[str | None, bool]:
    # Imported text is immutable through the API. File metadata also invalidates
    # this result if a local administrator replaces the file.
    try:
        text = read_chapter_text(path)
    except (ImportFailure, JobFailure) as error:
        return error.message, False
    try:
        narration_chunks(text, limits, saved=True)
    except JobFailure as error:
        return error.message, True
    return None, False


@dataclass(frozen=True)
class GenerationSettings:
    voice: str = "bf_emma"
    speed: float = 1.0
    formats: tuple[str, ...] = ("opus", "m4a")

    def __post_init__(self):
        if self.voice not in VOICE_NAMES:
            raise JobFailure("invalid_settings", "Select a supported British voice.")
        if isinstance(self.speed, bool) or not isinstance(self.speed, (int, float)) or not 0.5 <= self.speed <= 2 or not math.isfinite(self.speed):
            raise JobFailure("invalid_settings", "Speed must be between 0.5 and 2.")
        if not isinstance(self.formats, (tuple, list)) or not 1 <= len(self.formats) <= 2 or any(f not in ("opus", "m4a") for f in self.formats) or len(set(self.formats)) != len(self.formats):
            raise JobFailure("invalid_settings", "Formats must contain opus and/or m4a once each.")
        object.__setattr__(self, "speed", float(self.speed))
        object.__setattr__(self, "formats", tuple(sorted(self.formats)))

    def serialise(self) -> str:
        return json.dumps({**asdict(self), "pipeline": voice_pipeline(self.voice), "chunk_characters": CHUNK_CHARACTERS}, sort_keys=True, separators=(",", ":"))

    @classmethod
    def restore(cls, raw: str):
        data = json.loads(raw)
        if data.pop("pipeline") != voice_pipeline(data.get("voice")) or data.pop("chunk_characters") != CHUNK_CHARACTERS:
            raise JobFailure("unsupported_pipeline", "Job uses an unsupported pipeline version.")
        return cls(**data)


class JobStore:
    def __init__(self, root: Path, limits: Limits | None = None):
        self.root = Path(root).resolve()
        self.database = self.root / "metadata.sqlite3"
        self.limits = limits or Limits()

    def private_path(self, relative: str, directory: str) -> Path:
        path = (self.root / relative).resolve()
        if not path.is_relative_to(self.root / directory):
            raise JobFailure("invalid_path", "Private artifact path is invalid.")
        return path

    def chapter_narration_problem(self, relative: str) -> tuple[str | None, bool]:
        try:
            path = self.private_path(relative, "uploads")
            stat = path.stat()
        except (OSError, JobFailure):
            return "Chapter text is unavailable. Import it again to create new audio.", False
        return saved_narration_problem(path, (stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns), self.limits)

    def preview(self, settings: GenerationSettings) -> dict:
        # A fixed original sample uses the same durable queue, quotas and cache.
        # Reuse one private chapter instead of accumulating imports per click.
        relative = "uploads/voice-preview.txt"
        with connect(self.database) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT id FROM chapters WHERE text_path=?", (relative,)).fetchone()
            path = self.private_path(relative, "uploads")
            with path.open("wb") as stream:
                path.chmod(0o600)
                stream.write(PREVIEW_TEXT.encode())
            identifier = row[0] if row else insert_chapter(db, "Original British voice preview", relative)
        return self.enqueue(identifier, settings)

    def enqueue(self, chapter_id: int, settings: GenerationSettings | None = None) -> dict:
        if type(chapter_id) is not int or chapter_id <= 0:
            raise JobFailure("invalid_input", "chapter_id must be a positive integer.")
        settings = settings or GenerationSettings()
        with connect(self.database) as db:
            db.row_factory = sqlite3.Row
            # Serialise deduplication and admission quotas across all API processes.
            db.execute("BEGIN IMMEDIATE")
            chapter = db.execute("SELECT text_path FROM chapters WHERE id = ?", (chapter_id,)).fetchone()
            if chapter is None:
                raise JobFailure("missing_chapter", "Chapter does not exist.", 404)
            text = read_chapter_text(self.private_path(chapter["text_path"], "uploads"))
            return self._enqueue(db, chapter_id, text, settings)

    def enqueue_snapshot(self, chapter: Chapter, source_url: str | None, settings: GenerationSettings) -> dict:
        """Reuse an unchanged page, or commit its new snapshot and job together."""
        raw = chapter.text.encode("utf-8")
        created = None
        try:
            with connect(self.database) as db:
                db.row_factory = sqlite3.Row
                db.execute("BEGIN IMMEDIATE")
                for row in db.execute("""SELECT id, text_path FROM chapters
                        WHERE source_url IS ? AND title=? AND source_filename IS NULL ORDER BY id DESC""", (source_url, chapter.title)):
                    try:
                        with self.private_path(row["text_path"], "uploads").open("rb") as stream:
                            matches = stream.read(len(raw) + 1) == raw
                    except (OSError, JobFailure):
                        continue
                    if matches:
                        chapter_id = row["id"]
                        break
                else:
                    relative = f"uploads/{uuid4().hex}.txt"
                    path = self.private_path(relative, "uploads")
                    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    created = path
                    with os.fdopen(fd, "wb") as stream:
                        stream.write(raw)
                    chapter_id = insert_chapter(db, chapter.title, relative, source_url)
                job = self._enqueue(db, chapter_id, chapter.text, settings)
        except BaseException:
            if created is not None:
                created.unlink(missing_ok=True)
            raise
        return {"chapter": {"id": chapter_id, "title": chapter.title}, "job": job}

    def _enqueue(self, db, chapter_id: int, text: str, settings: GenerationSettings) -> dict:
        chunks = narration_chunks(text, self.limits)
        content_key = digest(text.encode())
        voice_key = digest(settings.voice.encode())
        settings_json = settings.serialise()
        settings_key = digest(settings_json.encode())
        cache_key = digest(f"{content_key}:{voice_key}:{settings_key}".encode())
        existing = db.execute("SELECT id, status FROM jobs WHERE cache_key = ? AND status IN ('queued','running','completed')", (cache_key,)).fetchone()
        if existing and existing["status"] == "completed" and not self.completed_valid(db, existing["id"]):
            db.execute("UPDATE jobs SET status='failed', error='output_integrity_failed' WHERE id=?", (existing["id"],))
            existing = None
        if existing:
            db.execute("INSERT OR IGNORE INTO chapter_jobs (chapter_id, job_id) VALUES (?, ?)",
                       (chapter_id, existing["id"]))
            return self._get(db, existing["id"])
        count, active, reserved = db.execute("""SELECT count(*),
            coalesce(sum(status IN ('queued','running') OR owner IS NOT NULL), 0),
            coalesce(sum(CASE WHEN status IN ('queued','running') OR owner IS NOT NULL THEN ? ELSE artifact_bytes END), 0)
            FROM jobs""", (self.limits.job_bytes,)).fetchone()
        if count >= self.limits.max_jobs:
            raise JobFailure("quota", "Narration history is full. In Activity, remove a cancelled or failed attempt, "
                             "or delete a recording you no longer need. Then try again.", 429)
        if active >= self.limits.max_active:
            raise JobFailure("quota", "The narration queue is full. Your request wasn’t queued. "
                             "Wait for a narration to finish, then try again.", 429)
        if reserved + self.limits.job_bytes > self.limits.storage_bytes:
            raise JobFailure("quota", "There isn’t enough space for new narration. Wait for active narration to finish "
                             "or delete a recording you no longer need in Activity, then try again.", 429)
        # Keep a durable high-water mark: SQLite otherwise reuses deleted IDs.
        identifier = db.execute("SELECT max(last_id, coalesce((SELECT max(id) FROM jobs), 0)) + 1 FROM generation_sequence WHERE singleton=1").fetchone()[0]
        db.execute("UPDATE generation_sequence SET last_id=? WHERE singleton=1", (identifier,))
        db.execute("""INSERT INTO jobs
            (id, chapter_id, content_key, voice_key, settings_key, cache_key, settings_json, total_chunks)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (identifier, chapter_id, content_key, voice_key, settings_key, cache_key, settings_json, len(chunks)))
        db.executemany("INSERT INTO job_chunks (job_id, position, text, content_key) VALUES (?, ?, ?, ?)",
                       [(identifier, i, chunk, digest(chunk.encode())) for i, chunk in enumerate(chunks)])
        db.execute("INSERT INTO chapter_jobs (chapter_id, job_id) VALUES (?, ?)", (chapter_id, identifier))
        return self._get(db, identifier)

    def _get(self, db, identifier: int) -> dict:
        job = db.execute("""SELECT id, chapter_id, status, content_key, voice_key, settings_key, cache_key,
            total_chunks, completed_chunks, error, created_at, started_at, finished_at, settings_json, owner
            FROM jobs WHERE id = ?""", (identifier,)).fetchone()
        if job is None:
            raise JobFailure("missing_job", "Job does not exist.", 404)
        result = dict(job)
        owner = result.pop("owner")
        result["deletable"] = result["status"] in {"completed", "cancelled", "failed"} and owner is None
        result["chapter_ids"] = [row[0] for row in db.execute("SELECT chapter_id FROM chapter_jobs WHERE job_id=? ORDER BY chapter_id", (identifier,))]
        result["linked_chapters"] = len(result["chapter_ids"])
        settings = json.loads(result.pop("settings_json") or "{}")
        result["voice"] = settings.get("voice")
        result["speed"] = settings.get("speed")
        result["formats"] = settings.get("formats", [])
        result["progress"] = job["completed_chunks"] / job["total_chunks"] if job["total_chunks"] else 0
        result["outputs"] = []
        if job["status"] == "completed":
            for output in db.execute("SELECT format, duration_seconds, byte_size FROM audio_outputs WHERE job_id = ? AND sha256 IS NOT NULL", (identifier,)):
                result["outputs"].append({**dict(output), "url": f"/api/jobs/{identifier}/outputs/{output['format']}"})
        return result

    def get(self, identifier: int) -> dict:
        with connect(self.database) as db:
            db.row_factory = sqlite3.Row
            return self._get(db, identifier)

    def library(self, offset: int, limit: int, *, resume: tuple[int, int] | None = None, search: str = "",
                locate_chapter: int | None = None, tracked_jobs: list[int] | None = None) -> dict:
        with connect(self.database) as db:
            db.row_factory = sqlite3.Row
            # Read a consistent page and queue without exposing text or disk paths.
            db.execute("BEGIN")
            where = "text_path != 'uploads/voice-preview.txt'"
            total = db.execute(f"SELECT count(*) FROM chapters WHERE {where}").fetchone()[0]
            library_total = total
            query = search.strip()
            match = searchable_title(query)
            narration_number = query[1:] if query.startswith("#") else ""
            params = ()
            if narration_number.isascii() and narration_number.isdecimal():
                digits = narration_number.lstrip("0")
                job_id = int(digits or "0") if len(digits) <= 19 else 0
                where += """ AND EXISTS (
                    SELECT 1 FROM chapter_jobs AS linked
                    WHERE linked.chapter_id = chapters.id AND linked.job_id = ?
                )"""
                params = (job_id if job_id <= 2**63 - 1 else 0,)
            elif match:
                db.create_function("searchable_title", 1, searchable_title, deterministic=True)
                where += " AND instr(searchable_title(title), ?) > 0"
                params = (match,)
            if match:
                total = db.execute(f"SELECT count(*) FROM chapters WHERE {where}", params).fetchone()[0]
            if locate_chapter is not None and db.execute(
                f"SELECT 1 FROM chapters WHERE {where} AND id = ?", (*params, locate_chapter),
            ).fetchone():
                rank = db.execute(f"SELECT count(*) FROM chapters WHERE {where} AND id > ?",
                                  (*params, locate_chapter)).fetchone()[0]
                offset = rank // limit * limit
            rows = db.execute(f"""SELECT id, title, created_at AS chapter_created_at, source_url, source_filename, text_path FROM chapters
                WHERE {where} ORDER BY id DESC LIMIT ? OFFSET ?""", (*params, limit, offset)).fetchall()
            queue_select = """SELECT jobs.id, chapters.title, chapters.source_url, chapters.source_filename,
                chapters.created_at AS chapter_created_at, chapters.text_path = 'uploads/voice-preview.txt' AS preview
                FROM jobs JOIN chapters ON chapters.id=jobs.chapter_id"""
            current = "(jobs.status IN ('queued','running') OR jobs.owner IS NOT NULL)"
            active_queue = db.execute(f"{queue_select} WHERE {current}").fetchall()
            history = db.execute(f"{queue_select} WHERE NOT {current} ORDER BY jobs.id DESC LIMIT ?",
                (ACTIVITY_LIMIT + 1,)).fetchall()
            activity_has_more = len(history) > ACTIVITY_LIMIT
            queue = sorted([*active_queue, *history[:ACTIVITY_LIMIT]], key=lambda row: row["id"], reverse=True)
            # An open composer or a just-cancelled job can outlive the recent history window.
            tracked_ids = set(tracked_jobs or ()) - {row["id"] for row in queue}
            tracked = []
            if tracked_ids:
                placeholders = ",".join("?" for _ in tracked_ids)
                tracked = db.execute(f"{queue_select} WHERE jobs.id IN ({placeholders}) ORDER BY jobs.id DESC",
                                     tuple(tracked_ids)).fetchall()
            titles = tuple({row["title"] for row in rows}
                           | {row["title"] for row in [*queue, *tracked] if not row["preview"]})
            duplicates = set()
            if titles:
                placeholders = ",".join("?" for _ in titles)
                duplicates = {row[0] for row in db.execute(f"""SELECT title FROM chapters
                    WHERE text_path != 'uploads/voice-preview.txt' AND title IN ({placeholders})
                    GROUP BY title HAVING count(*) > 1""", titles)}
            chapters = []
            for row in rows:
                chapter = {"id": row["id"], "title": row["title"], "created_at": row["chapter_created_at"]}
                problem, recoverable = self.chapter_narration_problem(row["text_path"])
                if problem:
                    chapter["narration_problem"] = problem
                if recoverable:
                    chapter["saved_text_url"] = f"/api/chapters/{row['id']}/text"
                if row["title"] in duplicates:
                    chapter.update(chapter_identity(row))
                chapter["jobs"] = [self._get(db, link[0]) for link in db.execute(
                    "SELECT job_id FROM chapter_jobs WHERE chapter_id=? ORDER BY job_id DESC", (row["id"],))]
                chapters.append(chapter)
            def describe_job(row):
                job = self._get(db, row["id"])
                job["title"] = row["title"]
                job["preview"] = bool(row["preview"])
                if not job["preview"] and row["title"] in duplicates:
                    job["chapter_identity"] = chapter_identity(row)
                return job
            jobs = [describe_job(row) for row in queue]
            result = {"chapters": chapters, "jobs": jobs, "total": total, "offset": offset, "limit": limit}
            if tracked_jobs:
                result["tracked_jobs"] = [describe_job(row) for row in tracked]
            result["activity_has_more"] = activity_has_more
            result["activity_history_limit"] = ACTIVITY_LIMIT
            result["narration_max_characters"] = self.limits.max_characters
            if match:
                result["library_total"] = library_total
            if not match and offset == 0 and 0 < len(chapters) < total and not any(
                job["outputs"] for chapter in chapters for job in chapter["jobs"]
            ):
                ready = db.execute("""SELECT chapter_jobs.chapter_id, chapter_jobs.job_id FROM chapter_jobs
                    JOIN chapters ON chapters.id=chapter_jobs.chapter_id
                    JOIN jobs ON jobs.id=chapter_jobs.job_id
                    WHERE chapters.id < ? AND chapters.text_path != 'uploads/voice-preview.txt'
                      AND jobs.status='completed' AND EXISTS (
                          SELECT 1 FROM audio_outputs WHERE job_id=jobs.id AND sha256 IS NOT NULL
                      )
                    ORDER BY chapter_jobs.chapter_id DESC, chapter_jobs.job_id DESC LIMIT 1""",
                    (chapters[-1]["id"],)).fetchone()
                if ready:
                    result["ready_beyond_page"] = self._resume(db, ready["chapter_id"], ready["job_id"])
            if resume is not None:
                result["resume"] = self._resume(db, *resume)
                if result["resume"] is None and db.execute(
                    "SELECT 1 FROM chapters WHERE id=?", (resume[0],),
                ).fetchone() is None:
                    result["resume_chapter_removed"] = True
            return result

    def _resume(self, db, chapter_id: int, job_id: int) -> dict | None:
        chapter = db.execute("""SELECT chapters.id, chapters.title, chapters.source_url, chapters.source_filename,
            chapters.created_at AS chapter_created_at,
            EXISTS (SELECT 1 FROM chapters AS other
                WHERE other.title=chapters.title AND other.id<>chapters.id
                  AND other.text_path != 'uploads/voice-preview.txt') AS same_title
            FROM chapters
            JOIN chapter_jobs ON chapter_jobs.chapter_id=chapters.id
            JOIN jobs ON jobs.id=chapter_jobs.job_id
            WHERE chapters.id=? AND jobs.id=? AND jobs.status='completed'
              AND chapters.text_path != 'uploads/voice-preview.txt'""", (chapter_id, job_id)).fetchone()
        if chapter is not None:
            job = self._get(db, job_id)
            if job["outputs"]:
                identity = {"id": chapter["id"], "title": chapter["title"]}
                if chapter["same_title"]:
                    identity.update(chapter_identity(chapter))
                return {"chapter": identity, "job": job}
        return None

    def _chapter_text_path(self, db, chapter_id: int) -> str:
        row = db.execute("""SELECT text_path FROM chapters
            WHERE id = ? AND text_path != 'uploads/voice-preview.txt'""", (chapter_id,)).fetchone()
        if row is None:
            raise JobFailure("missing_chapter", "Chapter does not exist.", 404)
        return row[0]

    def check_chapter(self, chapter_id: int) -> None:
        with connect(self.database) as db:
            self._chapter_text_path(db, chapter_id)

    def chapter_text_download(self, chapter_id: int) -> bytes:
        with connect(self.database) as db:
            relative = self._chapter_text_path(db, chapter_id)
        content = read_chapter_bytes(self.private_path(relative, "uploads"))
        if len(content) > MAX_TEXT_BYTES:
            raise JobFailure("too_large", "Chapter text exceeds the 1 MiB limit.", 413)
        return content

    def chapter_opening_lines(self, chapter_id: int) -> str:
        with connect(self.database) as db:
            row = db.execute("""SELECT chapter.text_path FROM chapters AS chapter
                WHERE chapter.id = ? AND chapter.text_path != 'uploads/voice-preview.txt'
                AND EXISTS (SELECT 1 FROM chapters AS other WHERE other.title = chapter.title
                    AND other.id != chapter.id AND other.text_path != 'uploads/voice-preview.txt')""",
                (chapter_id,)).fetchone()
        if row:
            try:
                with self.private_path(row[0], "uploads").open("rb") as stream:
                    sample = stream.read(4097)
                excerpt = " ".join(sample[:4096].decode("utf-8", errors="ignore").split())
                if excerpt:
                    return excerpt[:180].rstrip() + "…" if len(excerpt) > 180 or len(sample) > 4096 else excerpt
            except (OSError, JobFailure):
                pass
        raise JobFailure("opening_lines_unavailable", "Opening lines are unavailable for this chapter.", 404)

    def download_name(self, identifier: int, format: str) -> str:
        # A short ASCII basename avoids path components, controls and header syntax.
        import re
        with connect(self.database) as db:
            row = db.execute("""SELECT chapters.id, title, settings_json FROM chapters
                JOIN jobs ON jobs.chapter_id=chapters.id WHERE jobs.id=?""", (identifier,)).fetchone()
        title = re.sub(r"[^A-Za-z0-9_-]+", "-", row[1]).strip("-_")[:80] or "audio"
        voice = VOICE_NAMES.get(json.loads(row[2] or "{}").get("voice"))
        voice_suffix = f"-{voice}" if voice else ""
        return f"chapter-{row[0]}-{title}-recording-{identifier}{voice_suffix}.{format}"

    def completed_valid(self, db, identifier: int) -> bool:
        """Reuse only the intact set that originally passed media validation."""
        try:
            raw = db.execute("SELECT settings_json FROM jobs WHERE id=?", (identifier,)).fetchone()[0]
            formats = GenerationSettings.restore(raw).formats
            rows = list(db.execute("SELECT format, path, byte_size, sha256 FROM audio_outputs WHERE job_id=?", (identifier,)))
            if sorted(row[0] for row in rows) != list(formats):
                return False
            for row in rows:
                path = self.private_path(row[1], "audio/ready")
                if not 0 < row[2] <= self.limits.job_bytes or path.stat().st_size != row[2] or file_digest(path) != row[3]:
                    return False
            return True
        except (OSError, ValueError, TypeError, KeyError, JobFailure):
            return False

    def cancel(self, identifier: int) -> dict:
        with connect(self.database) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN IMMEDIATE")
            db.execute("""UPDATE jobs SET status = 'cancelled', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id = ? AND status IN ('queued','running')""", (identifier,))
            return self._get(db, identifier)

    def _generation_files(self, db, identifier):
        row = db.execute("SELECT status, owner, cache_key, settings_json FROM jobs WHERE id=?", (identifier,)).fetchone()
        if row is None:
            raise JobFailure("missing_job", "Generation does not exist. It may already have been deleted.", 404)
        if row[0] not in {"completed", "cancelled", "failed"} or row[1] is not None:
            raise JobFailure("job_active", "Cancel active generation first, then wait for the worker to stop before deleting.", 409)
        directories = [self.root / "audio" / area / str(identifier) for area in (".work", "ready")]
        # Reject symlinked parents as well as a symlinked job directory.
        # rmtree itself never follows symlinks nested inside the bundle.
        for directory in directories:
            for part in (directory.parent.parent, directory.parent, directory):
                if part.is_symlink() or (part.exists() and not part.is_dir()):
                    raise JobFailure("invalid_path", "Generation artifact path is invalid.", 409)
            if directory.resolve() != directory:
                raise JobFailure("invalid_path", "Generation artifact path is invalid.", 409)
        references, legacy_files = [], []
        for relative, format, sha256 in db.execute("SELECT path, format, sha256 FROM audio_outputs WHERE job_id=?", (identifier,)):
            path = self.root / relative
            # Schema-v1 exports were leaf files directly under audio.
            # Retain this bounded legacy layout, never arbitrary stored
            # paths or bundles. New jobs only own their numbered bundle.
            if row[2] is None and row[3] is None and sha256 is None and path.parent == self.root / "audio" and path.suffix == f".{format}":
                if path.is_symlink() or path.resolve() != path or (path.exists() and not path.is_file()):
                    raise JobFailure("invalid_path", "Generation artifact path is invalid.", 409)
                legacy_files.append(path)
            else:
                references.append((relative, directories[1]))
        references += [(path, directories[0]) for (path,) in db.execute("SELECT path FROM job_chunks WHERE job_id=? AND path IS NOT NULL", (identifier,))]
        for relative, directory in references:
            path = self.root / relative
            if not path.is_relative_to(directory) or path.resolve() != path or path == directory:
                raise JobFailure("invalid_path", "Generation artifact path is invalid.", 409)
        # Do not remove a bundle referenced by another job, even if
        # damaged metadata has violated the worker's ownership layout.
        for (relative,) in db.execute("SELECT path FROM audio_outputs WHERE job_id != ? UNION ALL SELECT path FROM job_chunks WHERE job_id != ? AND path IS NOT NULL", (identifier, identifier)):
            other_path = (self.root / relative).resolve()
            if other_path in legacy_files or any(other_path.is_relative_to(directory) for directory in directories):
                raise JobFailure("invalid_path", "Generation artifact is shared unexpectedly.", 409)
        return directories, legacy_files

    def _remove_generation(self, db, identifier, directories, legacy_files):
        for directory in directories:
            if directory.exists():
                shutil.rmtree(directory)
        for path in legacy_files:
            path.unlink(missing_ok=True)
        self._delete_generation_rows(db, identifier)

    def _delete_generation_rows(self, db, identifier):
        for table in ("audio_outputs", "job_chunks", "chapter_jobs"):
            db.execute(f"DELETE FROM {table} WHERE job_id=?", (identifier,))
        db.execute("UPDATE generation_sequence SET last_id=max(last_id, ?) WHERE singleton=1", (identifier,))
        db.execute("DELETE FROM jobs WHERE id=?", (identifier,))

    def delete(self, identifier: int) -> None:
        """Remove one terminal generation and retain its chapter."""
        try:
            with connect(self.database) as db:
                db.execute("BEGIN IMMEDIATE")
                self._remove_generation(db, identifier, *self._generation_files(db, identifier))
        except (RuntimeError, ValueError, TypeError) as exc:
            raise JobFailure("invalid_path", "Generation artifact path is invalid.", 409) from exc
        except OSError as exc:
            raise JobFailure("cleanup_failed", "Cleanup is incomplete. Generation metadata was retained; retry deletion.", 503) from exc
        except sqlite3.OperationalError as exc:
            raise JobFailure("cleanup_busy", "Generation cleanup is unavailable or busy. Refresh and retry.", 503) from exc

    def remove_chapter(self, chapter_id: int) -> dict:
        """Remove chapter text and recordings that no other chapter uses."""
        try:
            with connect(self.database) as db:
                # Exclude job claims, publication, imports and other removals.
                db.execute("BEGIN IMMEDIATE")
                relative = self._chapter_text_path(db, chapter_id)
                uploads = self.root / "uploads"
                path = self.root / relative
                if (path.parent != uploads or path.suffix != ".txt" or path.resolve() != path
                        or (path.exists() and not path.is_file())):
                    raise JobFailure("invalid_path", "Chapter text path is invalid.", 409)
                keep_text = any(path == (self.root / other).resolve() for (other,) in db.execute(
                    "SELECT DISTINCT text_path FROM chapters WHERE id != ?", (chapter_id,)))
                jobs = db.execute("""SELECT jobs.id, jobs.status, jobs.owner, jobs.chapter_id,
                        (SELECT min(other.chapter_id) FROM chapter_jobs AS other
                         WHERE other.job_id=jobs.id AND other.chapter_id != ?) AS retained_by
                    FROM jobs
                    WHERE jobs.chapter_id=? OR jobs.id IN (
                        SELECT job_id FROM chapter_jobs WHERE chapter_id=?
                    )""", (chapter_id, chapter_id, chapter_id)).fetchall()
                if any(status in {"queued", "running"} or owner is not None for _, status, owner, _, _ in jobs):
                    raise JobFailure("chapter_active",
                                     "Wait for this chapter’s narration to finish, or cancel it in Activity and try again.", 409)
                # Check every exclusive bundle before removing files from any of them.
                removable = {job_id: self._generation_files(db, job_id)
                             for job_id, _, _, _, retained_by in jobs if retained_by is None}
                for job_id, _, _, primary, retained_by in jobs:
                    if retained_by is not None and primary == chapter_id:
                        db.execute("UPDATE jobs SET chapter_id=? WHERE id=?", (retained_by, job_id))
                cleanup = [] if keep_text else [(relative, False)]
                for job_id, (directories, legacy_files) in removable.items():
                    cleanup.extend((item.relative_to(self.root).as_posix(), True) for item in directories)
                    cleanup.extend((item.relative_to(self.root).as_posix(), False) for item in legacy_files)
                    self._delete_generation_rows(db, job_id)
                db.execute("DELETE FROM chapter_jobs WHERE chapter_id=?", (chapter_id,))
                # Keep retry keys so a delayed retry cannot restore the chapter.
                for key, raw in db.execute("SELECT request_key, response_json FROM import_receipts"):
                    receipt = json.loads(raw)
                    if isinstance(receipt, dict) and receipt.get("status") == "imported" and receipt.get("id") == chapter_id:
                        db.execute("UPDATE import_receipts SET response_json=? WHERE request_key=?",
                                   ('{"status":"removed"}', key))
                db.execute("UPDATE chapter_sequence SET last_id=max(last_id, ?) WHERE singleton=1", (chapter_id,))
                db.execute("DELETE FROM chapters WHERE id=?", (chapter_id,))
                # Commit retirement before touching files. Pending file work survives
                # a crash or permission error, and none of those files is still served.
                db.executemany("INSERT OR IGNORE INTO chapter_cleanup (path, is_directory) VALUES (?, ?)", cleanup)
        except (RuntimeError, ValueError, TypeError) as exc:
            raise JobFailure("invalid_path", "Chapter files or stored references are invalid.", 409) from exc
        except OSError as exc:
            raise JobFailure("cleanup_failed", "Chapter files could not be checked. Try removal again.", 503) from exc
        except sqlite3.OperationalError as exc:
            raise JobFailure("cleanup_busy", "Chapter cleanup is unavailable or busy. Refresh and retry.", 503) from exc
        result = {"removed_job_ids": list(removable)}
        if not self.reap_chapter_files():
            result["cleanup_pending"] = True
        return result

    def reap_chapter_files(self) -> bool:
        """Finish committed removals, including ones interrupted by process shutdown."""
        complete = True
        try:
            with connect(self.database) as db:
                db.execute("BEGIN IMMEDIATE")
                for relative, is_directory in db.execute("SELECT path, is_directory FROM chapter_cleanup").fetchall():
                    path = self.root / relative
                    try:
                        if not self._safe_chapter_cleanup_path(db, path, is_directory):
                            raise ValueError("Invalid cleanup path")
                        if is_directory:
                            if path.exists():
                                shutil.rmtree(path)
                        else:
                            path.unlink(missing_ok=True)
                    except (OSError, RuntimeError, ValueError):
                        complete = False
                        continue
                    db.execute("DELETE FROM chapter_cleanup WHERE path=?", (relative,))
        except sqlite3.OperationalError:
            complete = False
        if not complete:
            log.warning("ChapterCast has pending file cleanup from removed chapters")
        return complete

    def _safe_chapter_cleanup_path(self, db, path, is_directory):
        if path.resolve() != path or not path.is_relative_to(self.root):
            return False
        relative = path.relative_to(self.root).as_posix()
        if is_directory:
            if path.parent not in (self.root / "audio/.work", self.root / "audio/ready"):
                return False
            if not path.name.isascii() or not path.name.isdecimal():
                return False
            return db.execute("SELECT 1 FROM jobs WHERE id=?", (path.name,)).fetchone() is None
        if path.parent == self.root / "uploads" and path.suffix == ".txt" and path.name != "voice-preview.txt":
            return db.execute("SELECT 1 FROM chapters WHERE text_path=?", (relative,)).fetchone() is None
        if path.parent == self.root / "audio" and path.suffix in {".m4a", ".opus"}:
            return db.execute("SELECT 1 FROM audio_outputs WHERE path=?", (relative,)).fetchone() is None
        return False

    def output(self, identifier: int, format: str) -> Path:
        with connect(self.database) as db:
            row = db.execute("""SELECT path, byte_size, sha256 FROM audio_outputs JOIN jobs ON jobs.id = job_id
                WHERE job_id = ? AND format = ? AND status = 'completed' AND sha256 IS NOT NULL""", (identifier, format)).fetchone()
        if row is None:
            raise JobFailure("missing_output", "Validated output is not available.", 404)
        path = self.private_path(row[0], "audio/ready")
        try:
            if path.stat().st_size != row[1] or file_digest(path) != row[2]:
                raise OSError("integrity")
        except OSError as exc:
            raise JobFailure("missing_output", "Validated output is not available.", 404) from exc
        return path


def file_digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()
