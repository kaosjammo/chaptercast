"""Import one public chapter from Archive of Our Own."""

import re
from urllib.parse import parse_qs, urlsplit

from bs4 import BeautifulSoup

from chaptercast.chapter_html import fetch_html
from chaptercast.http_transport import PinnedHTTPSConnection, resolve_public as resolve_address
from chaptercast.imports import Chapter, ImportFailure, html_paragraphs, text_chapter

HOSTS = {"archiveofourown.org", "www.archiveofourown.org"}
CHAPTER_PATH = re.compile(r"(?:/works/[1-9][0-9]{0,15}(?:/chapters/[1-9][0-9]{0,15})?|/chapters/[1-9][0-9]{0,15})/?")
BLOCKED = "AO3 did not provide a public chapter. Open it in AO3, then paste the text or upload an EPUB."


def validate_url(url: str, *, adult_confirmed: bool | None = None) -> str:
    error = ImportFailure("unsupported_url", "Use a public HTTPS AO3 work or chapter link.")
    if not isinstance(url, str) or len(url) > 512 or any(ord(c) <= 32 or ord(c) >= 127 for c in url):
        raise error
    try:
        parts = urlsplit(url)
        valid = (parts.scheme == "https" and parts.hostname in HOSTS and parts.port in {None, 443}
                 and parts.username is None and parts.password is None and CHAPTER_PATH.fullmatch(parts.path))
    except ValueError:
        raise error from None
    if not valid:
        raise error
    if adult_confirmed is None:
        adult_confirmed = parse_qs(parts.query).get("view_adult") == ["true"]
    query = "?view_adult=true" if adult_confirmed else ""
    # Discard fragments and unrelated query options, including entire-work mode.
    return f"https://{parts.hostname}{parts.path.rstrip('/')}{query}"


def resolve_public(host: str, timeout: float) -> tuple[int, tuple]:
    try:
        return resolve_address(host, timeout)
    except OSError as exc:
        raise ImportFailure("ao3_unavailable", "Could not resolve AO3. Paste the text or upload an EPUB instead.", 502) from exc
    except ValueError as exc:
        raise ImportFailure("unsafe_url", str(exc)) from exc


def parse_chapter(html: str, exclude_notes: bool = False) -> Chapter:
    soup = BeautifulSoup(html, "html.parser")
    roots = soup.select("#workskin > #chapters > .userstuff, #workskin > #chapters > .chapter > .userstuff[role='article']")
    if len(roots) != 1:
        raise ImportFailure("ao3_blocked", BLOCKED, 502)
    root = roots[0]
    work = soup.select_one("#workskin > .preface > h2.title")
    section = root.parent
    heading = section.select_one(":scope > .preface > h3.title") if section.get("id") != "chapters" else None
    work_title = " ".join(work.get_text().split()) if work else ""
    chapter_title = " ".join(heading.get_text().split()) if heading else ""
    title = " — ".join(filter(None, (work_title, chapter_title))) or "Imported AO3 chapter"
    for landmark in root.select(":scope > .landmark"):
        landmark.decompose()
    paragraphs = [html_paragraphs(root, exclude_notes)]
    if not exclude_notes:
        opening = list(soup.select("#workskin > .preface:not(.afterword) .notes.module > .userstuff"))
        closing = list(soup.select("#workskin > .afterword .notes.module > .userstuff"))
        if heading:
            opening.extend(section.select(":scope > .preface > .notes.module:not(.end) > .userstuff"))
            closing = section.select(":scope > .preface > .end.notes.module > .userstuff") + closing
        paragraphs = [
            *(html_paragraphs(note, False) for note in opening if note.get_text(strip=True)),
            *paragraphs,
            *(html_paragraphs(note, False) for note in closing if note.get_text(strip=True)),
        ]
    return text_chapter("\n\n".join(paragraphs), title=title[:200])


def fetch_chapter(url: str, exclude_notes: bool = False) -> tuple[Chapter, str]:
    initial_url = validate_url(url)
    adult_confirmed = bool(urlsplit(initial_url).query)

    def validate_destination(destination):
        # AO3 normally carries this choice across its work-to-chapter redirect in a cookie.
        # Keep only the user's explicit choice, without accepting or forwarding cookies.
        try:
            return validate_url(destination, adult_confirmed=adult_confirmed)
        except ImportFailure as exc:
            raise ImportFailure("ao3_blocked", BLOCKED, 502) from exc

    html, final_url = fetch_html(initial_url, validate_destination, resolve_public, PinnedHTTPSConnection,
                                 provider="ao3", label="AO3", blocked=BLOCKED)
    return parse_chapter(html, exclude_notes), final_url
