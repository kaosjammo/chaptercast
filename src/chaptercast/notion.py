"""Find and read shared Notion pages through Notion's fixed, read-only API."""

from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import stat
from time import monotonic, sleep
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID

from chaptercast.http_transport import PinnedHTTPSConnection, interrupt_at, resolve_public
from chaptercast.imports import Chapter, ImportFailure, text_chapter

API_HOST = "api.notion.com"
API_VERSION = "2026-03-11"
PAGE_ID = r"(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"
PAGE_PATH_ID = re.compile(rf"(?:^|-)({PAGE_ID})$", re.I)
TEXT_BLOCKS = {
    "paragraph", "heading_1", "heading_2", "heading_3", "heading_4", "bulleted_list_item",
    "numbered_list_item", "to_do", "quote", "callout", "toggle",
}
NESTED_BLOCKS = TEXT_BLOCKS | {"column_list", "column", "synced_block", "table"}
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_REQUESTS = 64
MAX_BLOCKS = 1500
MAX_DEPTH = 12


def page_id(link: str) -> UUID:
    invalid = ImportFailure("invalid_notion_link", "Paste a Notion page link copied from Share → Copy link.")
    if len(link) > 2048 or any(char.isspace() or ord(char) < 32 for char in link):
        raise invalid
    try:
        target = urlsplit(link)
        host = target.hostname or ""
        if (target.scheme != "https" or target.username is not None or target.password is not None
                or target.port not in (None, 443)
                or not (host in {"notion.so", "www.notion.so", "app.notion.com", "notion.site"} or host.endswith(".notion.site"))):
            raise invalid
        # A database view's open-page link identifies the row in ?p=.
        page = parse_qs(target.query, keep_blank_values=True).get("p")
        if page is not None:
            if len(page) != 1 or not re.fullmatch(PAGE_ID, page[0], re.I):
                raise invalid
            return UUID(page[0])
        match = PAGE_PATH_ID.search(target.path.rstrip("/").rsplit("/", 1)[-1])
        if not match:
            raise invalid
        return UUID(match[1])
    except ValueError as exc:
        raise invalid from exc


def read_token(path: Path) -> str:
    """Read only a private regular file. Never echo the token or file contents."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
                raise ValueError("permissions")
            token = stream.read(258).strip().decode("ascii")
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", token):
                raise ValueError("token")
    except (OSError, ValueError) as exc:
        raise ImportFailure(
            "notion_not_configured",
            "Notion is not connected. Set up the read-only connection on your ChapterCast computer, then try again.",
            503,
        ) from exc
    return token


def response_error() -> ImportFailure:
    return ImportFailure("notion_unavailable", "Could not finish reading this page from Notion. Try again in a moment.", 502)


def page_limit() -> ImportFailure:
    return ImportFailure("notion_page_limit", "This Notion page is too large or deeply nested to narrate in one go. Try a smaller page.", 413)


def rich_text(parts: list) -> str:
    return "".join(part["plain_text"] for part in parts)


def page_title(page: dict) -> str:
    title = next((rich_text(prop["title"]) for prop in page["properties"].values() if prop["type"] == "title"), "")
    return " ".join(title.split())[:200] or "Untitled Notion page"


class NotionPage:
    def __init__(self, token: str, max_characters: int):
        self.token = token
        self.max_characters = max_characters
        self.deadline = monotonic() + 20
        self.address = None
        self.requests = 0
        self.blocks = 0
        self.characters = 0
        self.parts: list[str] = []

    def get(self, path: str, query: dict | None = None) -> dict:
        return self._request(path + (f"?{urlencode(query)}" if query else ""))

    def search(self, query: str, cursor: str) -> dict:
        body = {
            "page_size": 20,
            "filter": {"property": "object", "value": "page"},
            "sort": {"timestamp": "last_edited_time", "direction": "descending"},
        }
        if query:
            body["query"] = query
        if cursor:
            body["start_cursor"] = cursor
        result = self._request("/v1/search", body)
        try:
            if result["object"] != "list" or not isinstance(result["results"], list):
                raise response_error()
            pages = []
            for page in result["results"]:
                if page["object"] != "page" or page.get("archived") or page.get("in_trash"):
                    continue
                identifier = UUID(page["id"])
                pages.append({"title": page_title(page), "url": f"https://www.notion.so/{identifier.hex}",
                              "edited": page.get("last_edited_time", "")[:10]})
            more = result["has_more"]
            next_cursor = result.get("next_cursor") if more else None
            if type(more) is not bool or (more and (not isinstance(next_cursor, str)
                    or not 0 < len(next_cursor) <= 256 or next_cursor == cursor)):
                raise response_error()
            return {"pages": pages, "cursor": next_cursor}
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            raise response_error() from exc

    def _request(self, path: str, search_body: dict | None = None) -> dict:
        for attempt in range(2):
            self.requests += 1
            if self.requests > MAX_REQUESTS:
                raise page_limit()
            try:
                if self.address is None:
                    self.address = resolve_public(API_HOST, min(3, self.remaining()))
                family, address = self.address
                connection = PinnedHTTPSConnection(API_HOST, family, address, min(5, self.remaining()), deadline=self.deadline)
                try:
                    with interrupt_at(connection, self.deadline):
                        # Only validated IDs enter the request path. Never follow redirects.
                        headers = {
                            "Authorization": f"Bearer {self.token}",
                            "Notion-Version": API_VERSION,
                            "Accept": "application/json",
                        }
                        if search_body is None:
                            connection.request("GET", path, headers=headers)
                        else:
                            headers["Content-Type"] = "application/json"
                            connection.request("POST", path, body=json.dumps(search_body).encode(), headers=headers)
                        with connection.getresponse() as response:
                            self.remaining()
                            if response.status != 429:
                                return self.read_response(response)
                            delay = response.getheader("Retry-After") or ""
                finally:
                    connection.close()
            except (OSError, HTTPException, ValueError, RecursionError) as exc:
                raise response_error() from exc
            if attempt == 0 and delay in {"1", "2", "3", "4", "5"} and int(delay) < self.remaining():
                sleep(int(delay))
                continue
            raise ImportFailure("notion_busy", "Notion is receiving too many requests. Wait a few seconds, then try again.", 429)

    def remaining(self) -> float:
        remaining = self.deadline - monotonic()
        if remaining <= 0:
            raise response_error()
        return remaining

    def read_response(self, response) -> dict:
        if response.status == 401:
            raise ImportFailure("notion_invalid_token", "Update the Notion connection on your ChapterCast computer, then try again.", 503)
        if response.status in (403, 404):
            raise ImportFailure(
                "notion_page_access",
                "Check the link. In Notion, choose ••• → More → Add connections. "
                "Select your ChapterCast connection and try again.",
                404,
            )
        if response.status != 200:
            raise response_error()
        raw = bytearray()
        while True:
            self.remaining()
            piece = response.read1(min(65536, MAX_RESPONSE_BYTES + 1 - len(raw)))
            if not piece:
                break
            raw.extend(piece)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise page_limit()
        result = json.loads(raw)
        self.remaining()
        if not isinstance(result, dict):
            raise response_error()
        return result

    def children(self, block_id: UUID, depth: int = 0) -> None:
        if depth > MAX_DEPTH:
            raise page_limit()
        query: dict[str, int | str] = {"page_size": 100}
        cursors = set()
        while True:
            result = self.get(f"/v1/blocks/{block_id}/children", query)
            if result["object"] != "list" or not isinstance(result["results"], list):
                raise response_error()
            for block in result["results"]:
                self.blocks += 1
                if self.blocks > MAX_BLOCKS:
                    raise page_limit()
                kind = block["type"]
                if kind in TEXT_BLOCKS:
                    self.append(rich_text(block[kind]["rich_text"]))
                elif kind == "table_row":
                    self.append(". ".join(text for cell in block[kind]["cells"] if (text := rich_text(cell)).strip()))
                # Read text in containers, but do not follow child pages, linked databases or media.
                if block["has_children"] and kind in NESTED_BLOCKS:
                    self.children(UUID(block["id"]), depth + 1)
            if result["has_more"] is False:
                return
            cursor = result["next_cursor"]
            if result["has_more"] is not True or not isinstance(cursor, str) or not 0 < len(cursor) <= 256 or cursor in cursors:
                raise response_error()
            cursors.add(cursor)
            query["start_cursor"] = cursor

    def append(self, text: str) -> None:
        text = text.strip()
        if text:
            self.characters += len(text) + (2 if self.parts else 0)
            if self.characters > self.max_characters:
                raise page_limit()
            self.parts.append(text)

    def chapter(self, identifier: UUID) -> Chapter:
        try:
            page = self.get(f"/v1/pages/{identifier}")
            if page["object"] != "page" or UUID(page["id"]) != identifier:
                raise response_error()
            title = page_title(page)
            self.children(identifier)
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            raise response_error() from exc
        if not self.parts:
            raise ImportFailure("notion_empty", "This Notion page has no readable text. Try a page with text or headings.")
        return text_chapter("\n\n".join(self.parts), title=title)
