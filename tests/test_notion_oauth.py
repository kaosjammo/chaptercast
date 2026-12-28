"""Exercise sign-in through the ASGI app with a synthetic Notion issuer and workspace."""

from base64 import urlsafe_b64encode
from hashlib import sha256
import json
from time import time
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from chaptercast import notion_mcp as mcp
from chaptercast.app import create_app
from chaptercast.config import Settings
from chaptercast.imports import ImportFailure
from chaptercast.notion_auth import Connection, COOKIE, read, write


HOST = "studio.example.ts.net"
ORIGIN = f"https://{HOST}:8448"
OWNER = "author@example.test"
PAGE = UUID(int=7)
URL = f"https://www.notion.so/{PAGE.hex}"
STATUS = "/api/import/notion/status"
HEADERS = {"tailscale-user-login": OWNER, "origin": ORIGIN}


@pytest.fixture()
def client(monkeypatch, tmp_path):
    settings = Settings(data_dir=tmp_path, trusted_hosts=(HOST,), notion_origin=ORIGIN, notion_owner=OWNER)
    monkeypatch.setattr("chaptercast.worker.Worker.start", lambda self: True)
    monkeypatch.setattr("chaptercast.worker.Worker.stop", lambda self: None)
    with TestClient(create_app(settings, backend=object()), base_url=ORIGIN,
                    headers=HEADERS, follow_redirects=False) as client:
        yield client


@pytest.fixture()
def issuer(monkeypatch):
    calls = []

    def post(path, data, **kwargs):
        calls.append((path, data, kwargs))
        if path == "/register":
            assert data["redirect_uris"] == [ORIGIN + "/notion/callback"]
            assert data["token_endpoint_auth_method"] == "none"
            return {"client_id": "public-client"}
        if path == "/token":
            assert kwargs == {"form": True}
            assert data["resource"] == "https://mcp.notion.com/mcp"
            assert data["client_id"] == "public-client"
            if data["grant_type"] == "authorization_code":
                assert data["code"] == "one-use-code"
                return {"access_token": "first-access", "refresh_token": "first-refresh", "expires_in": 3600}
            assert data["refresh_token"] == "first-refresh"
            return {"access_token": "second-access", "refresh_token": "second-refresh"}
        assert path == "/mcp" and data["method"] == "tools/call"
        name = data["params"]["name"]
        headers = kwargs["headers"]
        assert headers["Mcp-Name"] == name and headers["Mcp-Method"] == "tools/call"
        assert headers["MCP-Protocol-Version"] == data["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"]
        assert headers["Authorization"] in ("Bearer first-access", "Bearer second-access")
        args = data["params"]["arguments"]
        if name == "notion-fetch":
            assert args == {"id": str(PAGE)}
            value = {"title": "A page", "url": URL, "metadata": {"type": "page"},
                     "text": '<page url="private"><properties>Private note</properties>\n<content>\n'
                             '# Heading\nA **story** and [link](https://example.org).\n'
                             '<page url="child">Other page</page>\n</content></page>'}
        else:
            value = {"results": [{"type": "page", "title": "A page", "url": URL, "highlight": "private"},
                                 {"type": "database", "url": URL}, {"type": "page", "url": "https://evil.test"}]}
            if name == "notion-list-pages":
                assert args["source"] == "recent"
                value["nextCursor"] = "some-cursor"
                return {"id": 1, "result": {"structuredContent": value}}
            assert name == "notion-search" and args == {"query": "story", "query_type": "internal"}
        return {"id": 1, "result": {"content": [{"type": "text", "text": json.dumps(value)}]}}

    monkeypatch.setattr(mcp, "post", post)
    return calls


def begin(client):
    response = client.post("/notion/start")
    assert response.status_code == 303
    cookie = response.headers["set-cookie"]
    assert all(x in cookie.lower() for x in ["secure", "httponly", "samesite=lax", "path=/"])
    location = urlsplit(response.headers["location"])
    assert (location.scheme, location.netloc, location.path) == ("https", "mcp.notion.com", "/authorize")
    params = parse_qs(location.query)
    assert params["code_challenge_method"] == ["S256"]
    assert params["redirect_uri"] == [ORIGIN + "/notion/callback"]
    assert params["resource"] == [mcp.RESOURCE]
    assert "code_verifier" not in params
    return params


def finish(client, params):
    return client.get("/notion/callback", params={"code": "one-use-code", "state": params["state"][0],
                                                   "iss": mcp.ISSUER})


def test_owner_only_and_explicit_origin(client, issuer):
    assert client.get(STATUS).json() == {"configured": False, "oauth": True}
    page = client.get("/notion/connect")
    assert "Connect to Notion" in page.text and page.headers["referrer-policy"] == "same-origin"
    assert page.headers["cache-control"] == "no-store"
    assert "script" not in page.text
    for headers in ({"origin": "null"}, {"origin": "https://elsewhere.example"}, {"sec-fetch-site": "cross-site"},
                    {"tailscale-user-login": "stranger"}, {"host": "localhost"}):
        assert client.post("/notion/start", headers=headers).status_code == 403
    del client.headers["origin"]
    assert client.post("/notion/start").status_code == 403
    assert not issuer


def test_sign_in_search_narrate_restart_refresh_disconnect(client, issuer):
    params = begin(client)
    done = finish(client, params)
    assert done.status_code == 303 and done.headers["location"] == "/notion/connected"
    assert COOKIE not in client.cookies
    verifier = issuer[1][1]["code_verifier"]
    assert urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().rstrip("=") == params["code_challenge"][0]
    assert "Notion is connected" in client.get("/notion/connected").text
    path = client.app.state.notion.path
    assert path.stat().st_mode & 0o777 == 0o600
    client.app.state.notion = Connection(client.app.state.settings)
    assert client.get(STATUS).json() == {"configured": True, "oauth": True}
    assert client.get(STATUS, headers={"tailscale-user-login": "other"}).json() == {"configured": False, "oauth": False}
    search = "/api/import/notion/search"
    assert client.post(search, headers={"tailscale-user-login": "other"}, json={}).status_code == 403
    first = client.post(search, json={})
    assert first.json() == {"pages": [{"title": "A page", "url": URL, "edited": ""}], "cursor": "some-cursor"}
    assert client.post(search, json={"cursor": "some-cursor"}).json()["cursor"] is None
    assert client.post(search, json={"query": "story"}).json()["pages"] == first.json()["pages"]
    write(path, read(path) | {"expires": time()})
    posted = client.post("/api/import/notion", json={"url": URL})
    assert posted.status_code == 202
    assert read(path)["refresh_token"] == "second-refresh"
    chapter = posted.json()["chapter"]["id"]
    assert client.get(f"/api/chapters/{chapter}/text").text == "Heading\n\nA story and link."
    assert client.post("/api/import/notion", json={"url": URL}).json() == posted.json()
    assert client.post("/notion/disconnect", headers={"tailscale-user-login": "other"}).status_code == 403
    assert client.post("/notion/disconnect").status_code == 303
    assert "access_token" not in read(path) and "refresh_token" not in read(path)
    assert not client.get(STATUS).json()["configured"]
    begin(client)
    assert [c[0] for c in issuer].count("/register") == 1


def test_replay_wrong_browser_cancel_and_timeout(client, issuer):
    params = begin(client)
    original = client.cookies.get(COOKIE)
    client.cookies.clear()
    assert "wasn’t completed" in finish(client, params).text
    client.cookies.set(COOKIE, original, domain=HOST, path="/")
    state = params["state"][0]
    for bad in ({"iss": "https://wrong.test"}, {"state": "other"}, {"code": ["a", "b"]}):
        r = client.get("/notion/callback", params={"state": state, "code": "one-use-code", **bad})
        assert "wasn’t completed" in r.text and "one-use-code" not in r.text
    client.get("/notion/callback", params={"state": state, "error": "access_denied"})
    assert "wasn’t completed" in finish(client, params).text
    params = begin(client)
    client.app.state.notion.pending[params["state"][0]] = (0, client.cookies.get(COOKIE), "verifier")
    assert "wasn’t completed" in finish(client, params).text
    assert len(issuer) == 1
    params = begin(client)
    assert finish(client, params).status_code == 303
    assert "wasn’t completed" in finish(client, params).text
    assert len(issuer) == 2


def test_invalid_refresh_forgets_access(client, issuer, monkeypatch):
    finish(client, begin(client))
    def expired(*args, **kwargs):
        raise mcp.Expired()
    monkeypatch.setattr(mcp, "post", expired)
    r = client.post("/api/import/notion/search", json={})
    assert r.status_code == 503 and not client.get(STATUS).json()["configured"]


def test_narrow_read_scope_and_no_partial_narration():
    with pytest.raises(ValueError):
        mcp.call("unused", "notion-update-page", {})
    with pytest.raises(ImportFailure):
        mcp.chapter({"truncated": True, "text": "Partial"}, PAGE, 100)
    with pytest.raises(ImportFailure):
        mcp.chapter({"text": "Wrong page", "url": f"https://notion.so/{UUID(int=8).hex}"}, PAGE, 100)
    with pytest.raises(ImportFailure):
        mcp.chapter({"text": "A long page"}, PAGE, 2)
    with pytest.raises(ValueError):
        Settings(notion_owner=OWNER, notion_origin="https://untrusted.example", trusted_hosts=(HOST,))


@pytest.mark.parametrize("mime", ["text/event-stream", "application/json"])
def test_pinned_response_transport(monkeypatch, mime):
    from email.message import Message

    class Response:
        status = 200
        headers = Message()
        headers["Content-Type"] = mime

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def read(self, length):
            assert length == mcp.MAX_RESPONSE_BYTES + 1
            payload = json.dumps({"id": 1, "result": {"structuredContent": {"pages": []}}})
            if mime == "text/event-stream":
                payload = ": ping\r\n\r\nevent: message\r\ndata: " + payload + "\r\n\r\n"
            return payload.encode()

    class Transport:
        def __init__(self, host, family, address, timeout, **kwargs):
            assert host == "mcp.notion.com"

        def request(self, method, path, **kwargs):
            assert (method, path) == ("POST", "/mcp")
            assert kwargs["headers"]["Authorization"] == "Bearer test-value"

        def getresponse(self):
            return Response()

        def close(self):
            pass

    monkeypatch.setattr(mcp, "resolve_public", lambda *args: (None, None))
    monkeypatch.setattr(mcp, "PinnedHTTPSConnection", Transport)
    assert mcp.call("test-value", "notion-list-pages", {"source": "recent"}) == {"pages": []}
    Response.status = 302
    with pytest.raises(ImportFailure):
        mcp.call("test-value", "notion-list-pages", {"source": "recent"})


@pytest.mark.parametrize("property_text", [
    "Notes <content> Keep this private", "<content>Other notes</content>",
    "Notes </content> not for narration",
])
def test_never_narrate_property_markup(property_text):
    text = (f'<page url="{URL}"><properties>{property_text}</properties>'
            '<content>Only the story.</content></page>')
    with pytest.raises(ImportFailure):
        mcp.chapter({"text": text}, PAGE, 1000)


def test_native_origin_required_for_page_requests(client, issuer):
    finish(client, begin(client))
    del client.headers["origin"]
    for endpoint, body in [("/api/import/notion/search", {}), ("/api/import/notion/search", {"query": "story"}),
                           ("/api/import/notion", {"url": URL})]:
        assert client.post(endpoint, json=body).status_code == 403
        response = client.post(endpoint, json=body, headers={"Origin": ORIGIN})
        assert response.status_code in (200, 202)
