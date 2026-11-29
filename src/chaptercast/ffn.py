"""Single-chapter FFN fetch: allowlist, public DNS, pinned TLS and hard limits."""

import re
from urllib.parse import urlsplit

from bs4 import BeautifulSoup

from chaptercast.chapter_html import fetch_html
from chaptercast.http_transport import PinnedHTTPSConnection, resolve_public as resolve_address
from chaptercast.imports import Chapter, ImportFailure, MAX_HTML_BYTES, html_paragraphs

HOSTS = {"fanfiction.net", "www.fanfiction.net", "m.fanfiction.net"}
FETCH_SECONDS = 20
MAX_REDIRECTS = 3
BLOCKED = "FanFiction.net blocked this request or returned a bot/interstitial page. Paste text or upload TXT/EPUB instead."


def validate_url(url: str) -> str:
    if not isinstance(url, str) or len(url) > 512 or any(ord(c) <= 32 or ord(c) >= 127 for c in url):
        raise ImportFailure("unsupported_url", "Use a public HTTPS FanFiction.net chapter URL.")
    try:
        parts = urlsplit(url)
        valid = (parts.scheme == "https" and parts.hostname in HOSTS and parts.port in {None, 443}
                 and parts.username is None and parts.password is None and not parts.query and not parts.fragment
                 and re.fullmatch(r"/s/[1-9][0-9]{0,11}/[1-9][0-9]{0,5}(?:/[A-Za-z0-9_-]+)?/?", parts.path))
    except ValueError:
        valid = False
    if not valid:
        raise ImportFailure("unsupported_url", "Only HTTPS FanFiction.net /s/story/chapter URLs without queries or credentials are supported.")
    return f"https://{parts.hostname}{parts.path}"


def resolve_public(host: str, timeout: float) -> tuple[int, tuple]:
    try:
        return resolve_address(host, timeout)
    except OSError as exc:
        raise ImportFailure("ffn_unavailable", "Could not resolve FanFiction.net within the time limit. Paste/upload instead.", 502) from exc
    except ValueError as exc:
        raise ImportFailure("unsafe_url", str(exc)) from exc


def parse_chapter(html: str, exclude_notes: bool = False) -> Chapter:
    soup = BeautifulSoup(html, "html.parser")
    title = soup.title.get_text(" ", strip=True) if soup.title else "Imported FFN chapter"
    challenge = re.search(r"just a moment|attention required|verify you are human|checking your browser", title, re.I)
    if challenge or soup.select_one('#challenge-form, #cf-chl-widget, [id^="cf-chl"], script[src*="/cdn-cgi/challenge-platform/"]'):
        raise ImportFailure("ffn_blocked", BLOCKED, 502)
    roots = soup.select("#storytext")
    if len(roots) != 1:
        raise ImportFailure("ffn_blocked", BLOCKED, 502)
    text = html_paragraphs(roots[0], exclude_notes)
    return Chapter(text, title[:200])


def fetch_chapter(url: str, exclude_notes: bool = False) -> tuple[Chapter, str]:
    html, final_url = fetch_html(url, validate_url, resolve_public, PinnedHTTPSConnection,
                                 provider="ffn", label="FanFiction.net", blocked=BLOCKED,
                                 max_bytes=MAX_HTML_BYTES, timeout=FETCH_SECONDS, max_redirects=MAX_REDIRECTS)
    return parse_chapter(html, exclude_notes), final_url
