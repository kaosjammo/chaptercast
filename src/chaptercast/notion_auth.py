"""Single-owner OAuth connection for a private Tailscale Serve installation."""

from base64 import urlsafe_b64encode
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import stat
import tempfile
from threading import RLock
from time import monotonic, time
from urllib.parse import urlencode

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from chaptercast import notion_mcp as mcp
from chaptercast.imports import ImportFailure
from chaptercast.notion import response_error

router = APIRouter(prefix="/notion", include_in_schema=False)
COOKIE = "__Host-chaptercast-notion"
LIFETIME = 600


def unavailable():
    return ImportFailure("notion_not_configured", "Connect to Notion to read a page.", 503)


def rejected():
    return ImportFailure("notion_owner", "Open ChapterCast through the owner’s Tailscale connection.", 403)


def read(path: Path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                    or info.st_mode & 0o077 or info.st_size > 65536):
                raise unavailable()
            data = json.load(stream)
            if not isinstance(data, dict):
                raise unavailable()
            return data
    except FileNotFoundError:
        return {}
    except (ValueError, OSError, RecursionError) as exc:
        raise unavailable() from exc


def write(path: Path, data: dict):
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temp = Path(stream.name)
            stream.write(json.dumps(data).encode())
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    except OSError as exc:
        raise unavailable() from exc
    finally:
        if temp:
            temp.unlink(missing_ok=True)


def field(data, key):
    value = data.get(key)
    if not isinstance(value, str) or not value.isascii() or not value.isprintable() or not 0 < len(value) <= 16384:
        raise response_error()
    return value


class Connection:
    def __init__(self, settings):
        self.origin = settings.notion_origin
        self.owner = settings.notion_owner
        self.callback = self.origin + "/notion/callback"
        self.path = settings.data_dir / "notion-oauth.json"
        self.lock = RLock()
        self.pending = {}

    def allowed(self, request):
        return (bool(self.origin) and str(request.base_url).rstrip("/") == self.origin
                and request.headers.getlist("tailscale-user-login") == [self.owner])

    def state(self):
        data = read(self.path)
        if data and (data.get("redirect_uri") != self.callback or data.get("owner") != self.owner):
            raise unavailable()
        return data

    def connected(self):
        return bool(self.state().get("access_token"))

    def begin(self):
        with self.lock:
            data = self.state()
            if data.get("access_token"):
                raise ImportFailure("notion_connected", "Disconnect the current workspace first.", 409)
            if not data:
                registration = mcp.post("/register", {
                    "client_name": "ChapterCast", "redirect_uris": [self.callback],
                    "grant_types": ["authorization_code", "refresh_token"],
                    "response_types": ["code"], "token_endpoint_auth_method": "none",
                })
                data = {"client_id": field(registration, "client_id"), "redirect_uri": self.callback,
                        "owner": self.owner}
                write(self.path, data)
            state, cookie, verifier = (secrets.token_urlsafe(40) for _ in range(3))
            challenge = urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().rstrip("=")
            self.pending = {k: v for k, v in self.pending.items() if v[0] > monotonic()}
            if len(self.pending) >= 16:
                self.pending.pop(next(iter(self.pending)))
            self.pending[state] = (monotonic() + LIFETIME, cookie, verifier)
            return mcp.ISSUER + "/authorize?" + urlencode({
                "response_type": "code", "client_id": data["client_id"], "resource": mcp.RESOURCE,
                "redirect_uri": self.callback, "code_challenge": challenge,
                "code_challenge_method": "S256", "state": state, "scope": "default",
            }), cookie

    def exchange(self, data, **params):
        try:
            grant = mcp.post("/token", {
                "resource": mcp.RESOURCE, "client_id": data["client_id"], **params,
            }, form=True)
        except mcp.Expired as exc:
            if "refresh_token" in params:
                self.disconnect()
            raise unavailable() from exc
        lifetime = grant.get("expires_in", 3600)
        if (not isinstance(lifetime, (float, int)) or not 0 < lifetime <= 315360000
                or str(grant.get("token_type", "Bearer")).lower() != "bearer"):
            raise response_error()
        data["access_token"] = field(grant, "access_token")
        data["expires"] = time() + lifetime
        if grant.get("refresh_token"):
            data["refresh_token"] = field(grant, "refresh_token")
        write(self.path, data)
        return data["access_token"]

    def finish(self, query, cookie):
        with self.lock:
            state = query.get("state")
            pending = self.pending.get(state)
            if (not pending or pending[0] <= monotonic() or not cookie or cookie != pending[1]
                    or any(len(query.getlist(k)) > 1 for k in ("state", "code", "iss", "error"))
                    or query.get("iss", mcp.ISSUER) != mcp.ISSUER):
                raise rejected()
            del self.pending[state]
            if "error" in query or not query.get("code") or self.connected():
                raise unavailable()
            self.exchange(self.state(), grant_type="authorization_code", code=field(query, "code"),
                          redirect_uri=self.callback, code_verifier=pending[2])
            self.pending.clear()

    def disconnect(self):
        with self.lock:
            self.pending.clear()
            data = self.state()
            if data:
                write(self.path, {k: data[k] for k in ("redirect_uri", "client_id", "owner")})

    def token(self, rejected_token=None):
        with self.lock:
            data = self.state()
            if not data.get("access_token"):
                raise unavailable()
            if data["expires"] > time() + 45 and data["access_token"] != rejected_token:
                return data["access_token"]
            if not data.get("refresh_token"):
                self.disconnect()
                raise unavailable()
            return self.exchange(data, grant_type="refresh_token", refresh_token=data["refresh_token"])

    def call(self, name, arguments):
        token = self.token()
        try:
            return mcp.call(token, name, arguments)
        except mcp.Expired:
            token = self.token(token)
            try:
                return mcp.call(token, name, arguments)
            except mcp.Expired as exc:
                with self.lock:
                    if self.state().get("access_token") == token:
                        self.disconnect()
                raise unavailable() from exc

    def search(self, query, cursor):
        if query:
            payload = self.call("notion-search", {"query": query, "query_type": "internal"})
        else:
            params = {"source": "recent", "limit": 20}
            if cursor:
                params["cursor"] = cursor
            payload = self.call("notion-list-pages", params)
        result = mcp.pages(payload)
        if query or result["cursor"] == cursor:
            result["cursor"] = None
        return result

    def chapter(self, identifier, limit):
        result = self.call("notion-fetch", {"id": str(identifier)})
        return mcp.chapter(result, identifier, limit)


def owner(request):
    connection = request.app.state.notion
    if not connection.allowed(request):
        raise rejected()
    if request.method == "POST" and request.headers.getlist("origin") != [connection.origin]:
        raise rejected()
    return connection


def screen(title, detail, action=None):
    # Only application-owned copy goes into this document. Never reflect OAuth parameters.
    form = ""
    if action == "retry":
        form = '<a href="/notion/connect">Try again</a>'
    elif action:
        label = "Connect to Notion" if action == "start" else "Disconnect Notion"
        form = f'<form method="post" action="/notion/{action}"><button>{label}</button></form>'
    return HTMLResponse(f"""<!doctype html><html lang="en-AU"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · ChapterCast</title><style>
body{{background:#faf6ec;color:#133d38;font:1.05rem/1.55 system-ui;margin:0}}
main{{max-width:29rem;margin:12vh auto;padding:1.5rem}}h1{{font:700 2.3rem/1.08 Georgia,serif}}
button,a{{display:block;text-align:center;font:inherit;font-weight:600;padding:1rem;color:inherit}}
button{{background:#133d38;color:#fff;border:0;border-radius:1rem;width:100%;cursor:pointer}}
</style><main><strong>ChapterCast</strong><h1>{title}</h1><p>{detail}</p>{form}
<a href="/#notion-url">Return to ChapterCast</a></main></html>""",
        headers={"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"})


@router.get("/connect")
def connect(request: Request):
    if owner(request).connected():
        return screen("Notion is connected", "Disconnect to forget the sign-in on this server. Saved chapters and recordings will stay in your library. You can also revoke access in Notion settings.", "disconnect")
    return screen("Listen to your pages", "Choose your workspace in Notion. Notion may grant editing access too. ChapterCast only lists, searches and reads pages. Narrated text and audio are saved in your private library, available to everyone who can open it.", "start")


@router.post("/start")
def start(request: Request):
    connection = owner(request)
    try:
        url, cookie = connection.begin()
    except (mcp.Expired, ImportFailure):
        return screen("Couldn’t start sign-in", "Check your connection and try again.", "retry")
    response = RedirectResponse(url, status_code=303)
    response.set_cookie(COOKIE, cookie, max_age=LIFETIME, secure=True, httponly=True, samesite="lax")
    return response


@router.get("/callback")
def callback(request: Request):
    connection = owner(request)
    try:
        connection.finish(request.query_params, request.cookies.get(COOKIE))
    except ImportFailure:
        return screen("Sign-in wasn’t completed", "This link may have expired or the request was cancelled. Try again in the same browser.", "retry")
    response = RedirectResponse("/notion/connected", status_code=303)
    response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="lax")
    return response


@router.get("/connected")
def connected(request: Request):
    if not owner(request).connected():
        return RedirectResponse("/notion/connect", status_code=303)
    return screen("Notion is connected", "Return to the Android app or open ChapterCast below to choose a page.")


@router.post("/disconnect")
def disconnect(request: Request):
    owner(request).disconnect()
    return RedirectResponse("/notion/connect", status_code=303)
