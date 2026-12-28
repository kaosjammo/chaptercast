"""Application factory with private runtime initialisation and static UI."""

from contextlib import asynccontextmanager
from ipaddress import ip_address
from pathlib import Path
from typing import Annotated

from fastapi import Body, FastAPI, Query, Request
from fastapi import Path as ApiPath
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import Field
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from chaptercast import notion_auth
from chaptercast.config import Settings
from chaptercast.database import initialise
from chaptercast.import_api import router
from chaptercast.imports import ImportFailure
from chaptercast.job_api import router as job_router
from chaptercast.jobs import JobFailure, JobStore
from chaptercast.narration_setup import NarrationSetup
from chaptercast.worker import Backend, Worker
from chaptercast.tts import available_backend

STATIC_DIR = Path(__file__).parent / "static"
JobId = Annotated[int, Field(ge=1, le=2**63 - 1)]
TrackedJobs = Annotated[list[JobId] | None, Query(max_length=4)]


def create_app(settings: Settings | None = None, *, backend: Backend | None = None) -> FastAPI:
    settings = settings if settings is not None else Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        settings.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        for name in ("uploads", "models", "audio"):
            (settings.data_dir / name).mkdir(mode=0o700, exist_ok=True)
        initialise(settings.data_dir / "metadata.sqlite3")
        app.state.jobs = JobStore(settings.data_dir)
        await run_in_threadpool(app.state.jobs.reap_chapter_files)
        narration = backend if backend is not None else await run_in_threadpool(
            available_backend, settings.data_dir / "models", settings.inference_threads)
        app.state.worker = Worker(app.state.jobs, narration)
        app.state.narration_setup = await run_in_threadpool(
            NarrationSetup, app.state.worker, settings.data_dir / "models", settings.inference_threads)
        await run_in_threadpool(app.state.worker.start)
        try:
            yield
        finally:
            await run_in_threadpool(app.state.narration_setup.close)
            await run_in_threadpool(app.state.worker.stop)

    app = FastAPI(title="ChapterCast", lifespan=lifespan)
    app.state.settings = settings
    app.state.notion = notion_auth.Connection(settings)
    app.include_router(notion_auth.router)
    app.include_router(router)
    app.include_router(job_router)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[
        "127.0.0.1", "localhost", "[::1]", settings.host, *settings.trusted_hosts,
    ], www_redirect=False)

    @app.middleware("http")
    async def private_responses(request, call_next):
        # Loopback alone does not prevent a website from sending local writes.
        # Headerless native clients remain usable; browser writes must be same-origin.
        origins = request.headers.getlist("origin")
        foreign_write = request.method not in {"GET", "HEAD", "OPTIONS"} and (
            (origins and origins != [str(request.base_url).rstrip("/")])
            or request.headers.get("sec-fetch-site", "none") not in {"same-origin", "none"}
        )
        if foreign_write:
            response = JSONResponse({"code": "cross_origin", "message": "Open ChapterCast directly to perform this action."}, status_code=403)
        else:
            response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        # The owner-only consent form needs a same-origin Origin on its POST.
        response.headers["Referrer-Policy"] = "same-origin" if request.url.path == "/notion/connect" else "no-referrer"
        return response

    def library_response(request, offset, limit, resume_chapter, resume_job, tracked_jobs, search="", locate_chapter=None):
        resume = (resume_chapter, resume_job) if resume_chapter is not None and resume_job is not None else None
        result = request.app.state.jobs.library(offset, limit, resume=resume, search=search,
                                               locate_chapter=locate_chapter, tracked_jobs=tracked_jobs)
        worker = request.app.state.worker
        result["worker"] = {"backend_ready": worker.backend is not None, "worker_owned": worker.owns_lock,
                            "voices": worker.voice_ids}
        return result

    @app.get("/api/library")
    def library(request: Request, offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
                resume_chapter: int | None = Query(None, ge=1, le=2**63 - 1),
                resume_job: int | None = Query(None, ge=1, le=2**63 - 1),
                locate_chapter: int | None = Query(None, ge=1, le=2**63 - 1),
                track_job: TrackedJobs = None):
        return library_response(request, offset, limit, resume_chapter, resume_job, track_job, locate_chapter=locate_chapter)

    @app.post("/api/library/search")
    def search_library(request: Request, offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
                       resume_chapter: int | None = Query(None, ge=1, le=2**63 - 1),
                       resume_job: int | None = Query(None, ge=1, le=2**63 - 1),
                       query: str = Body(..., embed=True, max_length=200), track_job: TrackedJobs = None):
        # Search terms can contain private titles. Keep them out of request URLs.
        return library_response(request, offset, limit, resume_chapter, resume_job, track_job, search=query)

    def local_setup(request):
        # Requests through a published host may play audio, but cannot install software.
        if (request.url.hostname not in {settings.host, "127.0.0.1", "localhost", "::1"}
                or request.client is None or request.headers.get("forwarded") or request.headers.get("x-forwarded-for")):
            return False
        try:
            return ip_address(request.client.host).is_loopback
        except ValueError:
            return False

    @app.get("/api/narration/setup")
    def narration_setup_status(request: Request):
        return request.app.state.narration_setup.status(local_setup(request))

    @app.post("/api/narration/setup", status_code=202)
    def install_narration(request: Request, model: str = Body(..., embed=True, max_length=32)):
        if not local_setup(request):
            raise JobFailure("local_setup_only", "Open ChapterCast on the server computer to install a model.", 403)
        return request.app.state.narration_setup.start(model)

    @app.get("/api/chapters/{chapter_id}/opening-lines")
    def chapter_opening_lines(request: Request, chapter_id: int = ApiPath(..., ge=1, le=2**63 - 1)):
        return {"excerpt": request.app.state.jobs.chapter_opening_lines(chapter_id)}

    @app.get("/api/chapters/{chapter_id}", status_code=204, include_in_schema=False)
    def check_chapter(request: Request, chapter_id: int = ApiPath(..., ge=1, le=2**63 - 1)):
        request.app.state.jobs.check_chapter(chapter_id)
        return Response(status_code=204)

    @app.delete("/api/chapters/{chapter_id}")
    def remove_chapter(request: Request, chapter_id: int = ApiPath(..., ge=1, le=2**63 - 1)):
        return request.app.state.jobs.remove_chapter(chapter_id)

    @app.get("/api/chapters/{chapter_id}/text")
    def download_chapter_text(request: Request, chapter_id: int = ApiPath(..., ge=1, le=2**63 - 1)):
        content = request.app.state.jobs.chapter_text_download(chapter_id)
        return Response(content, media_type="text/plain", headers={
            "Content-Disposition": f'attachment; filename="chapter-{chapter_id}.txt"',
        })

    @app.exception_handler(ImportFailure)
    async def import_error(request, exc: ImportFailure):
        return JSONResponse({"code": exc.code, "message": exc.message}, status_code=exc.status)

    @app.exception_handler(JobFailure)
    async def job_error(request, exc: JobFailure):
        return JSONResponse({"code": exc.code, "message": exc.message}, status_code=exc.status)
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/", include_in_schema=False)
    def shell() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/sw.js", include_in_schema=False)
    def service_worker() -> FileResponse:
        # Root URL gives the worker app-shell scope without a broad scope header.
        return FileResponse(STATIC_DIR / "sw.js", media_type="application/javascript")

    return app
