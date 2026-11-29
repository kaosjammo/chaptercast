"""Bounded submission and polling; requests never own generation execution."""

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, Response
from starlette.concurrency import run_in_threadpool
import json

from chaptercast.import_api import body
from chaptercast.jobs import GenerationSettings, JobFailure

router = APIRouter(prefix="/api/jobs")


@router.post("/preview", status_code=202)
async def preview(request: Request):
    raw = await body(request, 8192)
    try:
        data = json.loads(raw)
        if not isinstance(data, dict) or set(data) - {"voice", "speed", "formats"}:
            raise ValueError("fields")
        data.setdefault("voice", next(iter(request.app.state.worker.voice_ids), "bf_emma"))
        settings = GenerationSettings(**data)
    except (ValueError, TypeError, UnicodeError, RecursionError) as exc:
        raise JobFailure("invalid_input", "Provide supported preview settings.") from exc
    if settings.voice not in request.app.state.worker.voice_ids:
        raise JobFailure("backend_unavailable", "Set up the model for this voice in ChapterCast first.", 503)
    return await run_in_threadpool(request.app.state.jobs.preview, settings)


@router.post("", status_code=202)
async def enqueue(request: Request):
    raw = await body(request, 8192)
    try:
        data = json.loads(raw)
        if not isinstance(data, dict) or set(data) - {"chapter_id", "voice", "speed", "formats"} or "chapter_id" not in data:
            raise ValueError("fields")
        options = {k: v for k, v in data.items() if k != "chapter_id"}
        options.setdefault("voice", next(iter(request.app.state.worker.voice_ids), "bf_emma"))
        settings = GenerationSettings(**options)
    except (ValueError, TypeError, UnicodeError, RecursionError) as exc:
        raise JobFailure("invalid_input", "Provide a chapter_id and supported generation settings.") from exc
    voices = request.app.state.worker.voice_ids
    if voices and settings.voice not in voices:
        raise JobFailure("backend_unavailable", "Set up the model for this voice in ChapterCast first.", 503)
    return await run_in_threadpool(request.app.state.jobs.enqueue, data["chapter_id"], settings)


@router.get("/worker")
def worker_status(request: Request):
    worker = request.app.state.worker
    return {"backend_ready": worker.backend is not None, "worker_owned": worker.owns_lock,
            "error": worker.last_error}


@router.get("/{identifier}")
def job(identifier: int, request: Request):
    return request.app.state.jobs.get(identifier)


@router.delete("/{identifier}", status_code=204)
def delete(identifier: int, request: Request):
    request.app.state.jobs.delete(identifier)
    return Response(status_code=204)


@router.post("/{identifier}/cancel")
def cancel(identifier: int, request: Request):
    return request.app.state.jobs.cancel(identifier)


@router.get("/{identifier}/outputs/{format}")
@router.head("/{identifier}/outputs/{format}", include_in_schema=False)
def output(identifier: int, format: str, request: Request, inline: bool = False):
    path = request.app.state.jobs.output(identifier, format)
    return FileResponse(path, media_type={"opus": "audio/ogg", "m4a": "audio/mp4"}[format],
                        filename=request.app.state.jobs.download_name(identifier, format),
                        content_disposition_type="inline" if inline else "attachment",
                        headers={"Cache-Control": "private, no-store"})
