"""AO3 parser, transport and import tests with original synthetic chapters."""

from io import BytesIO
import socket

import pytest
from fastapi.testclient import TestClient

from chaptercast import ao3
from chaptercast.app import create_app
from chaptercast.config import Settings
from chaptercast.database import connect
from chaptercast.imports import ImportFailure

WORK_URL = "https://archiveofourown.org/works/701"
CHAPTER_URL = f"{WORK_URL}/chapters/13"
CHAPTER_MARKUP = """
<div class="chapter" id="chapter-2">
  <div class="chapter preface group">
    <h3 class="title"><a href="/works/701/chapters/13">Chapter 2</a>: The Causeway</h3>
    <div class="summary module"><blockquote class="userstuff">A chapter summary.</blockquote></div>
    <div class="notes module"><blockquote class="userstuff"><p>A chapter opening note.</p></blockquote></div>
  </div>
  <div class="userstuff module" role="article">
    <h3 class="landmark heading" id="work">Chapter Text</h3>
    <p>The lantern marked the <em>causeway</em>.</p><p>It turned blue.<br>They waited.</p>
    <p>A/N: An inline note.</p><script>ignore this</script>
  </div>
  <div class="chapter preface group">
    <div class="end notes module"><blockquote class="userstuff"><p>A chapter closing note.</p></blockquote></div>
  </div>
</div>
"""


def work_html(chapters):
    return f"""
    <div id="workskin">
      <div class="preface group">
        <h2 class="title heading">Letters from the Tide</h2>
        <h3 class="byline">Fixture author</h3>
        <div class="summary module"><blockquote class="userstuff">A work summary.</blockquote></div>
        <div class="notes module"><blockquote class="userstuff"><p>A work opening note.</p></blockquote></div>
      </div>
      <div id="chapters">{chapters}</div>
      <div class="afterword preface group">
        <div class="end notes module"><blockquote class="userstuff"><p>A work closing note.</p></blockquote></div>
      </div>
    </div>
    <div id="comments"><div class="userstuff">A comment outside the chapter.</div></div>
    """


def test_chapter_extracts_prose_and_author_notes_in_reading_order():
    chapter = ao3.parse_chapter(work_html(CHAPTER_MARKUP))
    assert chapter.title == "Letters from the Tide — Chapter 2: The Causeway"
    assert chapter.text.split("\n\n") == [
        "A work opening note.", "A chapter opening note.", "The lantern marked the causeway.",
        "It turned blue.\nThey waited.", "A/N: An inline note.", "A chapter closing note.", "A work closing note.",
    ]
    without_notes = ao3.parse_chapter(work_html(CHAPTER_MARKUP), exclude_notes=True)
    assert without_notes.text == "The lantern marked the causeway.\n\nIt turned blue.\nThey waited."


def test_single_chapter_work_uses_the_work_title():
    chapter = ao3.parse_chapter(work_html('<div class="userstuff"><p>A paper boat drifted into port.</p></div>'), True)
    assert chapter.title == "Letters from the Tide"
    assert chapter.text == "A paper boat drifted into port."


@pytest.mark.parametrize("content", [
    "<div id='main'><p>Log in to see this work.</p></div>",
    "<div id='main'><p>This work may contain adult content.</p></div>",
    work_html(CHAPTER_MARKUP * 2),
])
def test_interstitials_and_ambiguous_full_works_are_never_saved_as_a_chapter(content):
    with pytest.raises(ImportFailure) as failure:
        ao3.parse_chapter(content)
    assert failure.value.code == "ao3_blocked"


@pytest.mark.parametrize("url", [
    "http://archiveofourown.org/works/701",
    "https://archiveofourown.org.example.com/works/701",
    "https://elsewhere.example@archiveofourown.org/works/701",
    "https://archiveofourown.org:444/works/701",
    "https://archiveofourown.org/works/701/chapters/13/edit",
    "https://archiveofourown.org/works/0",
    "https://archiveofourown.org/works/701/chapters/%31",
])
def test_rejects_unsupported_urls_before_dns(monkeypatch, url):
    monkeypatch.setattr(ao3, "resolve_public", lambda *args: pytest.fail("must reject before DNS"))
    with pytest.raises(ImportFailure) as failure:
        ao3.fetch_chapter(url)
    assert failure.value.code == "unsupported_url"


def test_only_explicit_adult_choice_survives_url_normalisation():
    assert ao3.validate_url(WORK_URL + "?view_full_work=true&show_comments=true#workskin") == WORK_URL
    assert ao3.validate_url(CHAPTER_URL + "?view_adult=true#work") == CHAPTER_URL + "?view_adult=true"
    assert ao3.validate_url(CHAPTER_URL + "?view_adult=false") == CHAPTER_URL


class Response:
    def __init__(self, status=200, location=None):
        self.status = status
        self.location = location
        self.stream = BytesIO(work_html(CHAPTER_MARKUP).encode())

    def getheader(self, name, default=None):
        return {"Content-Type": "text/html", "Location": self.location}.get(name, default)

    def read1(self, size):
        return self.stream.read(size)


@pytest.fixture
def transport(monkeypatch):
    calls, responses = [], []
    monkeypatch.setattr(ao3, "resolve_public", lambda host, timeout: (socket.AF_INET, ("8.8.8.8", 443)))

    class Connection:
        sock = None

        def __init__(self, host, family, address, timeout):
            self.host, self.address, self.closed = host, address, False
            calls.append(self)

        def request(self, method, target, headers):
            self.target, self.headers = target, headers

        def getresponse(self):
            return responses.pop(0)

        def close(self):
            self.closed = True

    monkeypatch.setattr(ao3, "PinnedHTTPSConnection", Connection)
    return calls, responses


@pytest.mark.parametrize("authorised", [False, True])
def test_work_redirect_to_chapter_keeps_only_the_users_choice(transport, authorised):
    calls, responses = transport
    query = "?view_adult=true" if authorised else ""
    redirected_query = "" if authorised else "?view_adult=true"
    responses.extend([Response(302, "/works/701/chapters/13" + redirected_query), Response()])
    _, source = ao3.fetch_chapter(WORK_URL + query)
    assert source == CHAPTER_URL + query
    assert [call.target for call in calls] == ["/works/701" + query, "/works/701/chapters/13" + query]
    assert all(call.closed and "Cookie" not in call.headers for call in calls)


@pytest.mark.parametrize("destination", ["/users/login", "https://outside.example/works/701"])
def test_redirects_to_login_or_other_hosts_report_paste_fallback(transport, destination):
    calls, responses = transport
    responses.append(Response(302, destination))
    with pytest.raises(ImportFailure) as failure:
        ao3.fetch_chapter(WORK_URL)
    assert failure.value.code == "ao3_blocked"
    assert len(calls) == 1 and calls[0].closed


def test_malformed_redirect_fails_without_a_second_connection(transport):
    calls, responses = transport
    responses.append(Response(302, "https://[invalid/works/701"))
    with pytest.raises(ImportFailure) as failure:
        ao3.fetch_chapter(WORK_URL)
    assert failure.value.code == "unsafe_redirect"
    assert len(calls) == 1 and calls[0].closed


def test_url_api_saves_selected_ao3_chapter_and_replays_receipt(tmp_path, transport):
    calls, responses = transport
    responses.append(Response())
    payload = {"url": CHAPTER_URL, "title": "Causeway", "exclude_notes": True}
    headers = {"Idempotency-Key": "a" * 32, "X-ChapterCast-Import-For-Narration": "1"}
    with TestClient(create_app(Settings(data_dir=tmp_path)), base_url="http://127.0.0.1") as client:
        first = client.post("/api/import/url", json=payload, headers=headers)
        assert first.status_code == 201
        assert first.json()["title"] == "Causeway"
        assert first.json()["paragraphs"] == 2
        assert client.post("/api/import/url", json=payload, headers=headers).json() == first.json()
    with connect(tmp_path / "metadata.sqlite3") as db:
        path, source = db.execute("SELECT text_path, source_url FROM chapters").fetchone()
    assert source == CHAPTER_URL
    assert (tmp_path / path).read_text() == "The lantern marked the causeway.\n\nIt turned blue.\nThey waited."
    assert len(calls) == 1


def test_blocked_url_api_leaves_the_library_unchanged(tmp_path, transport):
    _, responses = transport
    responses.append(Response(429))
    with TestClient(create_app(Settings(data_dir=tmp_path)), base_url="http://127.0.0.1") as client:
        result = client.post("/api/import/url", json={"url": CHAPTER_URL})
        assert result.status_code == 502
        assert result.json()["code"] == "ao3_blocked"
        assert client.get("/api/library").json()["total"] == 0
