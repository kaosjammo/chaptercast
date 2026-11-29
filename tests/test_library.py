"""Original library fixtures. Transport bytes do not establish playable audio."""

import json

from fastapi.testclient import TestClient

from chaptercast.app import create_app
from chaptercast.config import Settings
from chaptercast.database import connect, initialise
from chaptercast.jobs import GenerationSettings, digest


def test_library_persists_imports_jobs_and_cross_import_cache_links(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        assert client.get('/api/library').json()['chapters'] == []
        chapters = [client.post('/api/import/text', json={
            'title': title, 'text': 'Original library fixture. A little bell rings.'
        }).json() for title in ['<img src=x onerror=alert(1)>', 'Second original import']]
        job = client.post('/api/jobs', json={'chapter_id': chapters[0]['id']}).json()
        reused = client.post('/api/jobs', json={'chapter_id': chapters[1]['id']}).json()
        assert reused['id'] == job['id']
        library = client.get('/api/library').json()
        assert library['total'] == 2
        assert [c['id'] for c in library['chapters']] == [2, 1]
        assert all(c['jobs'][0]['id'] == job['id'] for c in library['chapters'])
        assert library['chapters'][1]['title'] == chapters[0]['title']
        assert library['chapters'][0]['jobs'][0]['voice'] == 'bf_emma'
        assert library['chapters'][0]['jobs'][0]['speed'] == 1
        assert 'text_path' not in json.dumps(library)
        assert 'Original library fixture.' not in json.dumps(library)
        assert client.get('/api/library?offset=1&limit=1').json()['chapters'][0]['id'] == 1
        assert client.get('/api/library?offset=-1').status_code == 422
        assert client.get('/api/library?limit=101').status_code == 422
        client.post(f"/api/jobs/{job['id']}/cancel")
    with TestClient(create_app(Settings(data_dir=tmp_path)), base_url="http://127.0.0.1") as client:
        library = client.get('/api/library').json()
        assert library['chapters'][0]['jobs'][0]['status'] == 'cancelled'
        assert client.get('/api/library').headers['cache-control'] == 'no-store'


def test_schema_two_migration_backfills_library_job_links(tmp_path):
    path = tmp_path / 'metadata.sqlite3'
    initialise(path)
    with connect(path) as db:
        db.execute('DROP TABLE chapter_jobs')
        db.execute('DROP TABLE epub_upload_sources')
        db.execute('ALTER TABLE chapters DROP COLUMN source_filename')
        db.execute('PRAGMA user_version = 2')
        db.execute("INSERT INTO chapters (title, text_path) VALUES ('Original migration fixture', 'uploads/test.txt')")
        db.execute("INSERT INTO jobs (chapter_id, status) VALUES (1, 'cancelled')")
    initialise(path)
    with connect(path) as db:
        assert db.execute('SELECT chapter_id, job_id FROM chapter_jobs').fetchall() == [(1, 1)]
        assert db.execute('PRAGMA foreign_key_check').fetchall() == []


def test_library_can_locate_the_original_chapter_on_a_later_page(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        with connect(tmp_path / "metadata.sqlite3") as db:
            db.executemany("INSERT INTO chapters (title, text_path) VALUES (?, 'uploads/chapter.txt')",
                           [("Same title",)] * 23)
        preview = app.state.jobs.preview(GenerationSettings())
        first = client.get("/api/library").json()
        assert 1 not in {chapter["id"] for chapter in first["chapters"]}
        located = client.get("/api/library", params={"locate_chapter": 1}).json()
        assert (located["offset"], located["total"]) == (20, 23)
        assert [chapter["id"] for chapter in located["chapters"]] == [3, 2, 1]
        hidden_preview = client.get("/api/library", params={"locate_chapter": preview["chapter_id"]}).json()
        assert hidden_preview["chapters"] == first["chapters"]


def test_library_identifies_same_titles_across_pages_without_exposing_sources(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path)), base_url="http://127.0.0.1") as client:
        with connect(tmp_path / "metadata.sqlite3") as db:
            db.executemany("INSERT INTO chapters (title, text_path, source_url, created_at) VALUES (?, ?, ?, ?)", [
                ("Chapter One", "uploads/first.txt", "https://www.notion.so/private-page", "2026-08-01T10:15:00Z"),
                ("Chapter One", "uploads/second.txt", None, "2026-08-03T10:15:00Z"),
                ("Chapter Two", "uploads/third.txt", None, "2026-08-05T10:15:00Z"),
            ])
        for chapter_id, name in enumerate(("first", "second", "third"), 1):
            (tmp_path / f"uploads/{name}.txt").write_text(f"An original passage for the {name} synthetic chapter.")
            assert client.post("/api/jobs", json={"chapter_id": chapter_id}).status_code == 202
        inventory = client.get("/api/library?limit=1").json()
        first = inventory["chapters"][0]
        assert first["title"] == "Chapter Two" and "same_title" not in first
        history = {job["chapter_id"]: job for job in inventory["jobs"]}
        assert history[1]["chapter_identity"] == {
            "same_title": True, "created_at": "2026-08-01T10:15:00Z", "source_label": "Notion",
        }
        assert history[2]["chapter_identity"] == {"same_title": True, "created_at": "2026-08-03T10:15:00Z"}
        assert "chapter_identity" not in history[3]
        assert "private-page" not in json.dumps(inventory)
        for offset, chapter_id in [(0, 2), (1, 1)]:
            row = client.post(f"/api/library/search?limit=1&offset={offset}",
                              json={"query": "chapter one"}).json()["chapters"][0]
            assert (row["id"], row["same_title"]) == (chapter_id, True)
            assert row.get("source_label") == ("Notion" if chapter_id == 1 else None)
            assert "private-page" not in json.dumps(row) and "text_path" not in row


def test_same_title_uploads_expose_basenames_and_opening_lines_only_on_request(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path)), base_url="http://127.0.0.1") as client:
        north_text = "The blue lantern flickered. " + "We paused. " * 600 + "Unshared ending."
        chapters = []
        for filename, contents in [(r"C:\PrivateFolder\North.txt", north_text),
                                   ("/tmp/PrivateFolder/South.txt", "The red lantern stayed lit.")]:
            upload = client.post("/api/import/upload", params={"filename": filename, "title": "Harbour"},
                                 content=contents.encode())
            assert upload.status_code == 201
            chapters.append(upload.json()["id"])
        unique = client.post("/api/import/text", json={"title": "Original", "text": "A lone light."}).json()["id"]
        library = client.get("/api/library")
        assert [chapter.get("source_filename") for chapter in library.json()["chapters"]] == [None, "South.txt", "North.txt"]
        assert "PrivateFolder" not in library.text and "lantern" not in library.text
        north = client.get(f"/api/chapters/{chapters[0]}/opening-lines")
        assert north.status_code == 200 and north.headers["cache-control"] == "no-store"
        assert north.json()["excerpt"] == north_text[:180].rstrip() + "…"
        south = client.get(f"/api/chapters/{chapters[1]}/opening-lines")
        assert south.json() == {"excerpt": "The red lantern stayed lit."}
        assert client.get(f"/api/chapters/{unique}/opening-lines").status_code == 404
        assert client.get("/api/chapters/999/opening-lines").status_code == 404
        with connect(tmp_path / "metadata.sqlite3") as db:
            db.execute("UPDATE chapters SET text_path = 'uploads/voice-preview.txt' WHERE id = ?", (chapters[0],))
            db.execute("INSERT INTO chapters (title, text_path) VALUES ('Harbour', 'metadata.sqlite3')")
        assert client.get(f"/api/chapters/{chapters[0]}/opening-lines").status_code == 404
        assert client.get(f"/api/chapters/{unique + 1}/opening-lines").status_code == 404


def test_preview_is_in_queue_history_but_not_imported_library(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        preview = app.state.jobs.preview(GenerationSettings())
        library = client.get('/api/library').json()
        assert library['chapters'] == [] and library['total'] == 0
        assert library['jobs'][0]['id'] == preview['id']
        assert library['jobs'][0]['preview'] is True
        assert library['worker']['backend_ready'] is False


def test_activity_signals_truncation_only_after_one_hundred_entries(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        with connect(tmp_path / "metadata.sqlite3") as db:
            chapter = db.execute("INSERT INTO chapters (title, text_path) VALUES ('History', 'uploads/history.txt')").lastrowid
            db.executemany("INSERT INTO jobs (chapter_id, status) VALUES (?, 'cancelled')", [(chapter,)] * 100)
            db.execute("INSERT INTO chapter_jobs (chapter_id, job_id) SELECT chapter_id, id FROM jobs")
        at_limit = client.get("/api/library").json()
        assert len(at_limit["jobs"]) == 100 and at_limit["activity_has_more"] is False
        oldest = at_limit["jobs"][-1]["id"]

        with connect(tmp_path / "metadata.sqlite3") as db:
            newest = db.execute("INSERT INTO jobs (chapter_id, status) VALUES (?, 'cancelled')", (chapter,)).lastrowid
            db.execute("INSERT INTO chapter_jobs (chapter_id, job_id) VALUES (?, ?)", (chapter, newest))
        for response in (client.get("/api/library"), client.post("/api/library/search", json={"query": "history"})):
            assert response.status_code == 200
            result = response.json()
            assert result["activity_has_more"] is True
            assert len(result["jobs"]) == 100 and result["jobs"][0]["id"] == newest
            assert result["jobs"][-1]["id"] != oldest
            assert result["chapters"][0]["jobs"][-1]["id"] == oldest


def test_activity_keeps_older_running_and_queued_jobs_outside_the_history_limit(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        with connect(tmp_path / "metadata.sqlite3") as db:
            chapter = db.execute("INSERT INTO chapters (title, text_path) VALUES ('History', 'uploads/history.txt')").lastrowid
            db.executemany("INSERT INTO jobs (chapter_id, status) VALUES (?, ?)",
                           [(chapter, "running"), (chapter, "queued")] + [(chapter, "cancelled")] * 101)
        data = client.get("/api/library").json()
    live = [(job["id"], job["status"]) for job in data["jobs"] if job["status"] in ("running", "queued")]
    assert data["activity_has_more"] is True
    assert data["activity_history_limit"] == 100
    assert len(data["jobs"]) == 102
    assert live == [(2, "queued"), (1, "running")]


def test_library_tracks_exact_jobs_separately_from_recent_activity(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        preview = app.state.jobs.preview(GenerationSettings())
        with connect(tmp_path / "metadata.sqlite3") as db:
            db.execute("UPDATE jobs SET status='completed' WHERE id=?", (preview["id"],))
            db.execute("""INSERT INTO audio_outputs (job_id, format, path, byte_size, duration_seconds, sha256)
                VALUES (?, 'm4a', 'audio/ready/fixture.m4a', 1, 1, 'fixture')""", (preview["id"],))
            chapter = db.execute("INSERT INTO chapters (title, text_path) VALUES ('History', 'uploads/history.txt')").lastrowid
            db.executemany("INSERT INTO jobs (chapter_id, status) VALUES (?, 'cancelled')", [(chapter,)] * 101)
        ordinary = client.get("/api/library").json()
        params = [("track_job", identifier) for identifier in
                  (preview["id"], preview["id"], ordinary["jobs"][0]["id"], 999)]
        for response in (client.get("/api/library", params=params),
                         client.post("/api/library/search", params=params, json={"query": "history"})):
            assert response.status_code == 200
            data = response.json()
            assert data["jobs"] == ordinary["jobs"] and len(data["jobs"]) == 100
            sample, = data["tracked_jobs"]
            assert sample["id"] == preview["id"] and sample["preview"] is True
            assert sample["outputs"][0]["format"] == "m4a"
        assert client.get("/api/library", params=params + [("track_job", 1)]).status_code == 422
        assert client.get("/api/library", params={"track_job": 2**63}).status_code == 422


def test_search_matches_titles_across_pages_and_keeps_preview_out_of_results(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        with connect(tmp_path / "metadata.sqlite3") as db:
            titles = ["Café at 50%", "CAFÉ at 60%", *(f"New chapter {index}" for index in range(21))]
            db.executemany("INSERT INTO chapters (title, text_path) VALUES (?, 'uploads/chapter.txt')",
                           [(title,) for title in titles])
        preview = app.state.jobs.preview(GenerationSettings())
        inventory = client.get("/api/library").json()
        assert len(inventory["chapters"]) == 20
        assert not any("café" in chapter["title"].lower() for chapter in inventory["chapters"])

        response = client.post("/api/library/search", params={"offset": 1, "limit": 1}, json={"query": "  CaFe  "})
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        page = response.json()
        assert (page["total"], page["library_total"], page["offset"]) == (2, 23, 1)
        assert [chapter["title"] for chapter in page["chapters"]] == ["Café at 50%"]
        assert page["jobs"] == inventory["jobs"]
        literal = client.post("/api/library/search", json={"query": "50%"}).json()
        assert [chapter["title"] for chapter in literal["chapters"]] == ["Café at 50%"]
        empty = client.post("/api/library/search", json={"query": inventory["jobs"][0]["title"]}).json()
        assert empty["chapters"] == [] and empty["total"] == 0 and empty["library_total"] == 23
        assert empty["jobs"][0]["id"] == preview["id"]
        assert client.post("/api/library/search", json={"query": f"#{preview['id']}"}).json()["chapters"] == []
        assert client.post("/api/library/search", json={"query": "x" * 201}).status_code == 422


def test_library_resume_uses_the_linked_chapter_and_job_off_page(tmp_path):
    app = create_app(Settings(data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.1") as client:
        data = {"text": "Original shared narration fixture."}
        original = client.post("/api/import/text", json={**data, "title": "Original"}).json()
        reprise = client.post("/api/import/text", json={**data, "title": "Reprise"}).json()
        first = client.post("/api/jobs", json={"chapter_id": original["id"]}).json()
        reused = client.post("/api/jobs", json={"chapter_id": reprise["id"]}).json()
        assert reused["id"] == first["id"]
        with connect(tmp_path / "metadata.sqlite3") as db:
            db.execute("UPDATE jobs SET status='completed' WHERE id=?", (first["id"],))
            db.execute("""INSERT INTO audio_outputs (job_id, format, path, byte_size, duration_seconds, sha256)
                VALUES (?, 'm4a', 'audio/ready/fixture.m4a', 1, 1, 'fixture')""", (first["id"],))
            db.executemany("INSERT INTO chapters (title, text_path) VALUES (?, 'uploads/new.txt')",
                           [(f"New chapter {index}",) for index in range(21)])
            newest_chapter = db.execute("SELECT max(id) FROM chapters").fetchone()[0]
            db.executemany("INSERT INTO jobs (chapter_id, status) VALUES (?, 'cancelled')",
                           [(newest_chapter,)] * 101)
            db.execute("INSERT INTO chapter_jobs (chapter_id, job_id) SELECT chapter_id, id FROM jobs WHERE chapter_id=?",
                       (newest_chapter,))
            cancelled_id = db.execute("SELECT min(id) FROM jobs WHERE chapter_id=?", (newest_chapter,)).fetchone()[0]
        query = {"resume_chapter": reprise["id"], "resume_job": reused["id"]}
        library = client.get("/api/library", params=query).json()
        assert all(c["id"] != reprise["id"] for c in library["chapters"])
        assert library["resume"]["chapter"] == {"id": reprise["id"], "title": "Reprise"}
        assert library["resume"]["job"]["id"] == reused["id"]
        assert library["ready_beyond_page"] == library["resume"]
        assert all(job["id"] != reused["id"] for job in library["jobs"])
        assert "ready_beyond_page" not in client.get("/api/library?offset=20").json()
        filtered = client.post("/api/library/search", params=query, json={"query": "New chapter"}).json()
        assert filtered["total"] == 21 and filtered["library_total"] == 23
        assert filtered["resume"] == library["resume"]
        assert "ready_beyond_page" not in filtered
        by_recording = client.post("/api/library/search", json={"query": f" #00{first['id']} "}).json()
        assert by_recording["library_total"] == 23 and by_recording["total"] == 2
        assert {chapter["id"] for chapter in by_recording["chapters"]} == {original["id"], reprise["id"]}
        assert all(chapter["jobs"][0]["id"] == first["id"] for chapter in by_recording["chapters"])
        assert all(job["id"] != cancelled_id for job in library["jobs"])
        by_attempt = client.post("/api/library/search", json={"query": f"#{cancelled_id}"}).json()
        assert [chapter["id"] for chapter in by_attempt["chapters"]] == [newest_chapter]
        assert any(job["id"] == cancelled_id and job["status"] == "cancelled"
                   for job in by_attempt["chapters"][0]["jobs"])
        for missing in (library["jobs"][0]["id"] + 1, 2**63, int("9" * 199)):
            response = client.post("/api/library/search", json={"query": f"#{missing}"})
            assert response.status_code == 200 and response.json()["chapters"] == []
        query["resume_chapter"] = library["chapters"][0]["id"]
        assert client.get("/api/library", params=query).json()["resume"] is None
        with connect(tmp_path / "metadata.sqlite3") as db:
            db.execute("UPDATE chapters SET source_url=?, created_at=? WHERE id=?",
                       ("https://www.notion.so/private-reprise", "2026-08-01T10:15:00Z", reprise["id"]))
            db.execute("INSERT INTO chapters (title, text_path) VALUES ('Reprise', 'uploads/duplicate.txt')")
        query["resume_chapter"] = reprise["id"]
        chapter = client.get("/api/library", params=query).json()["resume"]["chapter"]
        assert chapter["id"] == reprise["id"] and chapter["title"] == "Reprise"
        assert chapter["same_title"] is True and chapter["source_label"] == "Notion"
        assert set(chapter) == {"id", "title", "same_title", "source_label", "created_at"}
        assert chapter["created_at"] == "2026-08-01T10:15:00Z"


def test_completed_output_range_and_safe_download_name(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path)), base_url="http://127.0.0.1") as client:
        chapter = client.post('/api/import/text', json={
            'title': '../"<Original> / café', 'text': 'Original transport fixture.'
        }).json()
        job = client.post('/api/jobs', json={'chapter_id': chapter['id']}).json()
        other = client.post('/api/jobs', json={'chapter_id': chapter['id'], 'voice': 'bm_george'}).json()
        path = tmp_path / 'audio/ready/fixture.opus'
        path.parent.mkdir(parents=True)
        raw = b'Original transport fixture bytes. ' * 8
        path.write_bytes(raw)
        with connect(tmp_path / 'metadata.sqlite3') as db:
            for recording in (job, other):
                db.execute("UPDATE jobs SET status='completed', completed_chunks=total_chunks WHERE id=?", (recording['id'],))
                db.execute('INSERT INTO audio_outputs (job_id, format, path, byte_size, duration_seconds, sha256) VALUES (?, ?, ?, ?, ?, ?)',
                           (recording['id'], 'opus', 'audio/ready/fixture.opus', len(raw), 1, digest(raw)))
        url = f"/api/jobs/{job['id']}/outputs/opus"
        response = client.get(url, headers={'Range': 'bytes=10-19'})
        assert response.status_code == 206
        assert response.content == raw[10:20]
        assert response.headers['content-range'] == f'bytes 10-19/{len(raw)}'
        assert response.headers['accept-ranges'] == 'bytes'
        assert client.get(url, headers={'Range': f'bytes={len(raw)}-'}).status_code == 416
        disposition = client.get(url).headers['content-disposition']
        assert '\r' not in disposition and '\n' not in disposition
        assert '%2F' not in disposition and '%3C' not in disposition
        assert 'chapter-1-' in disposition
        assert f"-recording-{job['id']}-Emma.opus" in disposition
        other_disposition = client.head(f"/api/jobs/{other['id']}/outputs/opus").headers['content-disposition']
        assert f"-recording-{other['id']}-George.opus" in other_disposition
        assert disposition.startswith('attachment;')
        inline = client.head(f'{url}?inline=true')
        assert inline.status_code == 200 and inline.content == b''
        assert inline.headers['content-disposition'].startswith('inline;')
        assert inline.headers['content-length'] == str(len(raw))
        assert client.get(f'{url}?inline=true', headers={'Range': 'bytes=0-1'}).content == raw[:2]
        path.write_bytes(b'damaged')
        assert client.get(url).status_code == 404
