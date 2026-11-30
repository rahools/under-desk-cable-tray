"""Generation service: runs tray.py (build123d) behind a small HTTP API.

Runs inside the Cloudflare Container (port 8080). The Worker calls POST /generate,
then fetches each file once and stores it in R2.

  POST   /generate            build the parts -> {job, report}
  GET    /files/{job}/{name}  download one generated file
  DELETE /jobs/{job}          drop a job's files (the Worker calls this after copying to R2)
  GET    /healthz
"""
from __future__ import annotations

import asyncio
import re
import shutil
import sys
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

# tray.py sits next to this file in the image and at the repo root in dev.
_here = Path(__file__).resolve().parent
for _p in (_here, _here.parent.parent):
    if (_p / "tray.py").exists():
        sys.path.insert(0, str(_p))
        break
import tray  # noqa: E402

JOBS_DIR = Path("/tmp/tray-jobs")
JOB_TTL_S = 600
JOB_RE = re.compile(r"^[0-9a-f]{32}$")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*\.(stl|step)$")

app = FastAPI(title="tray generator", docs_url=None, redoc_url=None)
_build_lock = asyncio.Lock()   # OCP is CPU-bound: one build at a time keeps memory predictable


class GenerateRequest(BaseModel):
    """Sizes in mm. Bounds keep requests sane and bound the cost of one build."""
    width: float = Field(tray.Params.tray_width, ge=60, le=300)
    length: float = Field(tray.Params.tray_length, ge=80, le=400)
    desk: float = Field(25.4, ge=10, le=80)
    tray_height: float = Field(tray.Params.tray_height, ge=40, le=250)
    overhang: float = Field(0.0, ge=0, le=60)
    bed_x: float = Field(tray.Params.bed_x, ge=100, le=500)
    bed_y: float = Field(tray.Params.bed_y, ge=100, le=500)
    thread: bool = True
    step: bool = False
    # Rails. A height/length of None means "automatic": up to the screw arm / between the clamps / full length.
    back_rail: bool = True
    front_rail: bool = True
    back_rail_height: float | None = Field(None, ge=20, le=300)
    front_rail_height: float = Field(tray.Params.front_rail_height, ge=20, le=250)
    back_rail_length: float | None = Field(None, ge=60, le=400)
    front_rail_length: float | None = Field(None, ge=60, le=400)


def _cleanup_old_jobs() -> None:
    if not JOBS_DIR.exists():
        return
    cutoff = time.time() - JOB_TTL_S
    for d in JOBS_DIR.iterdir():
        try:
            if d.is_dir() and d.stat().st_mtime < cutoff:
                shutil.rmtree(d, ignore_errors=True)
        except OSError:
            pass


def _build(req: GenerateRequest, job_dir: Path) -> dict:
    p = tray.params_from_options(
        width=req.width, length=req.length, desk=req.desk, tray_height=req.tray_height,
        overhang=req.overhang, bed=f"{req.bed_x:g}x{req.bed_y:g}", no_thread=not req.thread,
        back_rail=req.back_rail, front_rail=req.front_rail,
        back_rail_height=req.back_rail_height, front_rail_height=req.front_rail_height,
        back_rail_length=req.back_rail_length, front_rail_length=req.front_rail_length)
    return tray.generate(p, job_dir, tray.part_tags(p), step=req.step, assembly=True)


@app.get("/healthz")
def healthz() -> dict:
    return {"ok": True}


@app.post("/generate")
async def generate(req: GenerateRequest) -> dict:
    _cleanup_old_jobs()
    job = uuid.uuid4().hex
    job_dir = JOBS_DIR / job
    async with _build_lock:
        try:
            report = await run_in_threadpool(_build, req, job_dir)
        except RuntimeError as e:   # e.g. "thread union failed; try --no-thread"
            shutil.rmtree(job_dir, ignore_errors=True)
            raise HTTPException(422, f"{e} (try turning the printed thread off)") from e
        except Exception:
            shutil.rmtree(job_dir, ignore_errors=True)
            raise
    files = []
    for f in sorted(job_dir.iterdir()):
        files.append({"name": f.name, "size": f.stat().st_size})
    return {"job": job, "report": report, "files": files}


def _job_file(job: str, name: str) -> Path:
    if not JOB_RE.match(job) or not NAME_RE.match(name):
        raise HTTPException(404)
    path = JOBS_DIR / job / name
    if not path.is_file():
        raise HTTPException(404)
    return path


@app.get("/files/{job}/{name}")
def get_file(job: str, name: str) -> FileResponse:
    return FileResponse(_job_file(job, name), media_type="application/octet-stream", filename=name)


@app.delete("/jobs/{job}")
def delete_job(job: str) -> dict:
    if not JOB_RE.match(job):
        raise HTTPException(404)
    shutil.rmtree(JOBS_DIR / job, ignore_errors=True)
    return {"ok": True}


# Local dev convenience: serve the static page from the same process.
_public = _here.parent / "public"
if _public.is_dir():
    from fastapi.staticfiles import StaticFiles

    @app.get("/imperial", include_in_schema=False)
    def imperial() -> FileResponse:
        return FileResponse(_public / "index.html")

    app.mount("/", StaticFiles(directory=_public, html=True), name="public")
