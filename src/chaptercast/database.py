"""Versioned SQLite metadata and durable queue schema."""

from contextlib import contextmanager
from pathlib import Path
import sqlite3
from typing import Iterator

SCHEMA_VERSION = 8
SCHEMA_V1 = """
CREATE TABLE IF NOT EXISTS chapters (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    text_path TEXT NOT NULL,
    source_url TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY,
    chapter_id INTEGER NOT NULL REFERENCES chapters(id),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    started_at TEXT,
    finished_at TEXT
);
CREATE TABLE IF NOT EXISTS audio_outputs (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    format TEXT NOT NULL CHECK (format IN ('opus', 'm4a')),
    path TEXT NOT NULL,
    duration_seconds REAL CHECK (duration_seconds >= 0),
    byte_size INTEGER CHECK (byte_size >= 0),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (job_id, format)
);
"""

MIGRATION_V2 = """
ALTER TABLE audio_outputs RENAME TO old_audio_outputs;
ALTER TABLE jobs RENAME TO old_jobs;
CREATE TABLE jobs (
    id INTEGER PRIMARY KEY,
    chapter_id INTEGER NOT NULL REFERENCES chapters(id),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
    content_key TEXT,
    voice_key TEXT,
    settings_key TEXT,
    cache_key TEXT,
    settings_json TEXT,
    total_chunks INTEGER NOT NULL DEFAULT 0 CHECK (total_chunks >= 0),
    completed_chunks INTEGER NOT NULL DEFAULT 0
        CHECK (completed_chunks >= 0 AND completed_chunks <= total_chunks),
    artifact_bytes INTEGER NOT NULL DEFAULT 0 CHECK (artifact_bytes >= 0),
    owner TEXT,
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    started_at TEXT,
    finished_at TEXT
);
INSERT INTO jobs (id, chapter_id, status, error, created_at, started_at, finished_at)
SELECT id, chapter_id,
    CASE WHEN status IN ('queued', 'running') THEN 'failed' ELSE status END,
    CASE WHEN status IN ('queued', 'running') THEN 'legacy_job_not_resumable' ELSE error END,
    created_at, started_at, finished_at FROM old_jobs;
CREATE UNIQUE INDEX jobs_cache ON jobs(cache_key)
    WHERE status IN ('queued', 'running', 'completed');
CREATE TABLE audio_outputs (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    format TEXT NOT NULL CHECK (format IN ('opus', 'm4a')),
    path TEXT NOT NULL,
    duration_seconds REAL CHECK (duration_seconds >= 0),
    byte_size INTEGER CHECK (byte_size >= 0),
    sha256 TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (job_id, format)
);
INSERT INTO audio_outputs (id, job_id, format, path, duration_seconds, byte_size, created_at)
SELECT id, job_id, format, path, duration_seconds, byte_size, created_at FROM old_audio_outputs;
DROP TABLE old_audio_outputs;
DROP TABLE old_jobs;
CREATE TABLE job_chunks (
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    position INTEGER NOT NULL CHECK (position >= 0),
    text TEXT NOT NULL,
    content_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'completed')),
    path TEXT,
    sha256 TEXT,
    byte_size INTEGER,
    duration_seconds REAL,
    PRIMARY KEY (job_id, position)
);
"""

MIGRATION_V3 = """
CREATE TABLE chapter_jobs (
    chapter_id INTEGER NOT NULL REFERENCES chapters(id),
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    PRIMARY KEY (chapter_id, job_id)
);
INSERT INTO chapter_jobs (chapter_id, job_id) SELECT chapter_id, id FROM jobs;
"""


MIGRATION_V4 = """
CREATE TABLE IF NOT EXISTS generation_sequence (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    last_id INTEGER NOT NULL CHECK (last_id >= 0)
);
INSERT OR IGNORE INTO generation_sequence (singleton, last_id) VALUES (1, 0);
UPDATE generation_sequence SET last_id = max(last_id, coalesce((SELECT max(id) FROM jobs), 0));
"""

MIGRATION_V5 = """
CREATE TABLE IF NOT EXISTS import_receipts (
    request_key TEXT PRIMARY KEY,
    request_hash TEXT NOT NULL,
    response_json TEXT NOT NULL
);
"""

MIGRATION_V6 = """
ALTER TABLE chapters ADD COLUMN source_filename TEXT;
CREATE TABLE epub_upload_sources (
    upload_id TEXT PRIMARY KEY,
    filename TEXT NOT NULL
);
"""

MIGRATION_V7 = """
CREATE TABLE IF NOT EXISTS chapter_sequence (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    last_id INTEGER NOT NULL CHECK (last_id >= 0)
);
INSERT OR IGNORE INTO chapter_sequence (singleton, last_id) VALUES (1, 0);
UPDATE chapter_sequence SET last_id = max(last_id, coalesce((SELECT max(id) FROM chapters), 0));
"""

MIGRATION_V8 = """
CREATE TABLE IF NOT EXISTS chapter_cleanup (
    path TEXT PRIMARY KEY,
    is_directory INTEGER NOT NULL CHECK (is_directory IN (0, 1))
);
"""


def insert_chapter(db: sqlite3.Connection, title: str, text_path: str,
                   source_url: str | None = None, source_filename: str | None = None) -> int:
    # Start with a write so even imports without retry receipts reserve IDs in order.
    db.execute("""UPDATE chapter_sequence
        SET last_id = max(last_id, coalesce((SELECT max(id) FROM chapters), 0)) + 1
        WHERE singleton=1""")
    identifier = db.execute("SELECT last_id FROM chapter_sequence WHERE singleton=1").fetchone()[0]
    db.execute("""INSERT INTO chapters (id, title, text_path, source_url, source_filename)
        VALUES (?, ?, ?, ?, ?)""", (identifier, title, text_path, source_url, source_filename))
    return identifier


@contextmanager
def connect(path: Path) -> Iterator[sqlite3.Connection]:
    """Commit on success, roll back on error, and always close the connection."""
    db = sqlite3.connect(path, timeout=5)
    try:
        db.execute("PRAGMA foreign_keys = ON")
        with db:
            yield db
    finally:
        db.close()


def initialise(path: Path) -> None:
    with connect(path) as db:
        db.execute("BEGIN IMMEDIATE")
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if version > SCHEMA_VERSION:
            raise RuntimeError(f"unsupported SQLite schema version: {version}")
        if version < SCHEMA_VERSION:
            # A transaction keeps the tables and their version marker together.
            # execute() retains the admission lock; executescript() would first
            # commit it and allow another startup to race the schema migration.
            script = (SCHEMA_V1 if version == 0 else "")
            if version < 2:
                script += MIGRATION_V2
            if version < 3:
                script += MIGRATION_V3
            if version < 4:
                script += MIGRATION_V4
            if version < 5:
                script += MIGRATION_V5
            if version < 6:
                script += MIGRATION_V6
            if version < 7:
                script += MIGRATION_V7
            if version < 8:
                script += MIGRATION_V8
            for statement in script.split(";"):
                if statement.strip():
                    db.execute(statement)
            db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
