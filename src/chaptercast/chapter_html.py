"""Bounded HTML retrieval for supported chapter providers."""

import http.client
import time
from urllib.parse import urljoin, urlsplit

from chaptercast.http_transport import interrupt_at
from chaptercast.imports import ImportFailure, MAX_HTML_BYTES


def fetch_html(url, validate, resolve, connect, *, provider, label, blocked,
               max_bytes=MAX_HTML_BYTES, timeout=20, max_redirects=3) -> tuple[str, str]:
    """Fetch one HTML document, checking the destination at every redirect."""
    url = validate(url)
    deadline = time.monotonic() + timeout
    for hop in range(max_redirects + 1):
        parts = urlsplit(url)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ImportFailure(f"{provider}_unavailable", f"{label} request timed out. Paste/upload instead.", 502)
        family, address = resolve(parts.hostname, min(3, remaining))
        conn = connect(parts.hostname, family, address, min(10, max(.01, deadline - time.monotonic())))

        try:
            with interrupt_at(conn, deadline):
                path = parts.path + ("?" + parts.query if parts.query else "")
                conn.request("GET", path, headers={"User-Agent": "ChapterCast/0.1 (single chapter import)", "Accept": "text/html", "Accept-Encoding": "identity"})
                response = conn.getresponse()
                if response.status in {403, 429, 503}:
                    raise ImportFailure(f"{provider}_blocked", f"{label} returned HTTP {response.status}. {blocked}", 502)
                if response.status in {301, 302, 303, 307, 308}:
                    location = response.getheader("Location")
                    if not location or hop == max_redirects:
                        raise ImportFailure("unsafe_redirect", f"{label} redirect is missing or exceeds the redirect limit.")
                    try:
                        destination = urljoin(url, location)
                    except ValueError as exc:
                        raise ImportFailure("unsafe_redirect", f"{label} returned an invalid redirect.") from exc
                    url = validate(destination)
                    continue
                if response.status != 200:
                    raise ImportFailure(f"{provider}_unavailable", f"{label} chapter could not be retrieved. Paste/upload instead.", 502)
                if response.getheader("Content-Type", "").split(";")[0].strip().lower() != "text/html":
                    raise ImportFailure("invalid_response", f"{label} returned an unsupported content type.", 502)
                if response.getheader("Content-Encoding", "identity").lower() != "identity":
                    raise ImportFailure("invalid_response", f"{label} returned an unsupported compressed response.", 502)
                declared = response.getheader("Content-Length")
                if declared is not None:
                    try:
                        length = int(declared)
                    except ValueError as exc:
                        raise ImportFailure("invalid_response", f"{label} returned an invalid response length.", 502) from exc
                    if length < 0 or length > max_bytes:
                        raise ImportFailure("too_large", f"{label} response exceeds the 2 MiB limit.", 413)
                data = bytearray()
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise ImportFailure(f"{provider}_unavailable", f"{label} request timed out. Paste/upload instead.", 502)
                    live_socket = getattr(conn, "_live_socket", None) or conn.sock
                    if live_socket:
                        live_socket.settimeout(min(10, remaining))
                    chunk = response.read1(min(65536, max_bytes + 1 - len(data)))
                    if not chunk:
                        break
                    data.extend(chunk)
                    if len(data) > max_bytes:
                        raise ImportFailure("too_large", f"{label} response exceeds the 2 MiB limit.", 413)
                if declared is not None and len(data) != length:
                    raise ImportFailure("invalid_response", f"{label} returned an incomplete page.", 502)
                try:
                    html = data.decode("utf-8-sig")
                except UnicodeDecodeError as exc:
                    raise ImportFailure("invalid_response", f"{label} returned invalid UTF-8 HTML.", 502) from exc
                return html, url
        except (OSError, http.client.HTTPException) as exc:
            raise ImportFailure(f"{provider}_unavailable", f"{label} request failed or timed out. Paste/upload instead.", 502) from exc
        finally:
            conn.close()
    raise ImportFailure("unsafe_redirect", f"{label} redirect limit exceeded.")
