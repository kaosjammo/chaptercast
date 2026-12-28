"""A narrow client for Notion's hosted MCP service. No generic tool proxy."""

from html import unescape
from http.client import HTTPException
import json
import re
from time import monotonic
from urllib.parse import urlencode
from uuid import UUID

from bs4 import BeautifulSoup

from chaptercast.http_transport import PinnedHTTPSConnection, interrupt_at, resolve_public
from chaptercast.imports import ImportFailure, text_chapter
from chaptercast.notion import MAX_RESPONSE_BYTES, page_id, page_limit, response_error

HOST = "mcp.notion.com"
ISSUER = "https://" + HOST
RESOURCE = ISSUER + "/mcp"
VERSION = "2026-07-28"
READ_TOOLS = frozenset({"notion-search", "notion-list-pages", "notion-fetch"})


class Expired(Exception):
    """The server rejected the grant. No response text escapes the client."""


def post(path, data, *, headers=None, form=False):
    """Fixed HTTPS destinations, bounded response and no redirects or proxies."""
    if path not in ("/register", "/token", "/mcp"):
        raise ValueError("Unknown Notion endpoint")
    body = (urlencode(data) if form else json.dumps(data)).encode()
    fields = {"Content-Type": "application/x-www-form-urlencoded" if form else "application/json",
              "Accept": "application/json", **(headers or {})}
    deadline = monotonic() + 12
    try:
        family, address = resolve_public(HOST, 3)
        conn = PinnedHTTPSConnection(HOST, family, address, 10, deadline=deadline)
        try:
            with interrupt_at(conn, deadline):
                conn.request("POST", path, body=body, headers=fields)
                with conn.getresponse() as response:
                    if response.status == 401:
                        raise Expired()
                    if response.status == 429:
                        raise ImportFailure("notion_busy", "Notion is busy. Wait a moment and try again.", 429)
                    raw = response.read(MAX_RESPONSE_BYTES + 1)
                    if len(raw) > MAX_RESPONSE_BYTES:
                        raise page_limit()
                    if response.status == 400 and path == "/token":
                        if json.loads(raw).get("error") in ("invalid_grant", "invalid_client"):
                            raise Expired()
                    if response.status not in (200, 201):
                        raise response_error()
                    if response.headers.get_content_type() == "text/event-stream":
                        for event in raw.decode().replace("\r\n", "\n").split("\n\n"):
                            lines = [s[5:].lstrip() for s in event.splitlines() if s.startswith("data:")]
                            if lines:
                                item = json.loads("\n".join(lines))
                                if item.get("id") == 1:
                                    return item
                        raise response_error()
                    value = json.loads(raw)
                    if not isinstance(value, dict):
                        raise response_error()
                    return value
        finally:
            conn.close()
    except (OSError, HTTPException, ValueError, AttributeError, RecursionError) as exc:
        raise response_error() from exc


def call(token: str, name: str, arguments: dict) -> dict:
    if name not in READ_TOOLS:
        raise ValueError("Unsupported Notion operation")
    metadata = {"io.modelcontextprotocol/protocolVersion": VERSION,
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": {"name": "ChapterCast", "version": "1.2"}}
    reply = post("/mcp", {
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"_meta": metadata, "name": name, "arguments": arguments},
    }, headers={
        "Authorization": "Bearer " + token, "Accept": "application/json, text/event-stream",
        "MCP-Protocol-Version": VERSION, "Mcp-Method": "tools/call", "Mcp-Name": name,
    })
    try:
        if reply.get("id") != 1 or "error" in reply:
            raise response_error()
        result = reply["result"]
        if result.get("isError"):
            raise ImportFailure("notion_tool", "Notion couldn’t read this request. Check page access or try a page link.", 422)
        if isinstance(result.get("structuredContent"), dict):
            return result["structuredContent"]
        for entry in result["content"]:
            if entry.get("type") == "text":
                # A search response can include a separate explanatory note.
                try:
                    item = json.loads(entry["text"])
                except ValueError:
                    continue
                if isinstance(item, dict):
                    return item
    except (KeyError, AttributeError, ValueError, TypeError, RecursionError) as exc:
        raise response_error() from exc
    raise response_error()


def pages(payload: dict) -> dict:
    rows = payload.get("results", payload.get("pages"))
    if not isinstance(rows, list):
        raise response_error()
    found = {}
    for item in rows:
        if not isinstance(item, dict) or item.get("type", "page") != "page":
            continue
        try:
            identifier = page_id(item["url"]) if item.get("url") else UUID(item["id"])
        except (ImportFailure, KeyError, ValueError, TypeError, AttributeError):
            continue
        title = item.get("title") or "Untitled Notion page"
        date = item.get("timestamp") or item.get("last_edited_time") or ""
        if isinstance(title, str) and isinstance(date, str):
            found[identifier] = {"title": " ".join(title.split())[:200], "edited": date[:10],
                                 "url": f"https://www.notion.so/{identifier.hex}"}
    cursor = payload.get("nextCursor") or payload.get("next_cursor")
    if cursor is not None and (not isinstance(cursor, str) or len(cursor) > 2048):
        raise response_error()
    return {"pages": list(found.values()), "cursor": cursor}


def chapter(payload: dict, identifier: UUID, limit: int):
    """Extract only the page body, excluding ancestry, properties and embedded files."""
    text = payload.get("text")
    metadata = payload.get("metadata") or {}
    if (not isinstance(text, str) or not isinstance(metadata, dict)
            or metadata.get("type", "page") != "page" or not isinstance(payload.get("title", ""), (str, type(None)))):
        raise response_error()
    if payload.get("url") and (not isinstance(payload["url"], str) or page_id(payload["url"]) != identifier):
        raise response_error()
    if payload.get("truncated") or payload.get("unknown_block_count") or "<unknown " in text:
        raise page_limit()
    # A property can itself contain markup. Only accept one complete content
    # element belonging directly to the outer page, never a nested lookalike.
    if re.search(r"</?(?:content|page|properties|ancestor-path|database)\b", text, re.I):
        document = BeautifulSoup(text, "html.parser")
        wrappers = document.find_all("page", recursive=False)
        bodies = document.find_all("content")
        if (len(wrappers) != 1 or len(bodies) != 1 or bodies[0].parent is not wrappers[0]
                or len(re.findall(r"</content\s*>", text, re.I)) != 1
                or bodies[0].find(["properties", "ancestor-path"]) is not None):
            raise ImportFailure("notion_empty", "Couldn’t isolate this page’s text. Try sharing the passage instead.")
        text = bodies[0].decode_contents()
    # Notion enhanced Markdown uses XML-like blocks and inline Markdown.
    text = re.sub(r"(?ms)^[ \t]*```.*?^[ \t]*```[^\n]*", "", text)
    text = re.sub(r"(!?)\[([^\]\n]*)\]\([^()\n]*\)", lambda m: "" if m[1] else m[2], text)
    soup = BeautifulSoup(text, "html.parser")
    for tag in soup.find_all(["page", "database", "image", "video", "audio", "file", "pdf",
                              "bookmark", "embed", "script", "style", "properties", "pre"]):
        tag.decompose()
    for tag in soup.find_all(["br", "td", "th", "summary"]):
        tag.insert_before("\n")
    lines = []
    for line in soup.get_text().splitlines():
        line = re.sub(r"^\s*(?:#{1,6} |[-*+] (?:\[[ xX]\] )?|\d+\. |[>]+ )", "", line)
        line = re.sub(r"\s*\{(?:color|icon|toggle|url)=[^{}]*\}", "", line)
        line = line.replace("**", "").replace("~~", "").strip()
        if line and line != "---":
            lines.append(line)
    body = "\n\n".join(lines)
    if not body:
        raise ImportFailure("notion_empty", "This Notion page has no readable text.")
    if len(body) > limit:
        raise page_limit()
    title = payload.get("title") or "Untitled Notion page"
    return text_chapter(body, title=" ".join(unescape(title).split())[:200])
