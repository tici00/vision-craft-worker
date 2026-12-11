from __future__ import annotations

import hmac
import json
import os
import shutil
import subprocess

import modal
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

APP_NAME = "vision-craft-worker-serverless"
app = modal.App(APP_NAME)

# This image builds the existing TypeScript worker and reuses its hardened
# downloader + FFmpeg implementation. No service-role credential is included.
image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "ffmpeg", "ca-certificates")
    .run_commands(
        "curl -fsSL https://deb.nodesource.com/setup_22.x | bash -",
        "apt-get update && apt-get install -y nodejs",
    )
    .add_local_dir(".", remote_path="/app")
    .run_commands("cd /app && npm ci && npm run build")
)


class FrameJobRequest(BaseModel):
    videoUrl: str
    intervalSeconds: int = Field(default=30, ge=5, le=300)
    maxFrames: int = Field(default=12, ge=1, le=12)
    requestKey: str = Field(min_length=1, max_length=200)


@app.function(image=image, cpu=2, memory=4096, timeout=60 * 60, max_containers=4)
def extract_frames_task(video_url: str, interval_seconds: int, max_frames: int):
    payload = {
        "videoUrl": video_url,
        "intervalSeconds": interval_seconds,
        "maxFrames": max_frames,
        "maxResultBytes": 8 * 1024 * 1024,
    }
    result = subprocess.run(
        ["node", "/app/dist/cli/modal-frame-job.js"],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        timeout=55 * 60,
        check=False,
    )
    if result.returncode != 0:
        # The CLI never prints signed source URLs. Keep the surfaced error short.
        raise RuntimeError((result.stderr or "Frame extraction failed.")[:500])
    return json.loads(result.stdout)


def require_worker_token(token: str | None) -> None:
    expected = os.environ.get("VIDEO_WORKER_TOKEN", "")
    if not expected or not token or not hmac.compare_digest(token, expected):
        raise HTTPException(status_code=401, detail="Autenticação do worker inválida.")


api = FastAPI(title="Vision Craft Serverless Worker")


@api.get("/health")
async def health():
    ffmpeg = shutil.which("ffmpeg")
    return {
        "ok": bool(ffmpeg),
        "service": "vision-craft-worker-serverless",
        "ffmpeg": ffmpeg or None,
    }


@api.post("/frame-jobs", status_code=202)
async def create_frame_job(
    body: FrameJobRequest,
    x_worker_token: str | None = Header(default=None),
):
    require_worker_token(x_worker_token)
    # requestKey is validated for API compatibility. Durable idempotency and
    # cross-restart requestKey lookup are deliberately not claimed in this POC.
    call = extract_frames_task.spawn(
        body.videoUrl,
        body.intervalSeconds,
        body.maxFrames,
    )
    return {"ok": True, "jobId": call.object_id, "job": {
        "id": call.object_id, "status": "queued", "progress": 0, "frames": [],
    }}


def get_call_result(call_id: str):
    try:
        call = modal.FunctionCall.from_id(call_id)
        return call.get(timeout=0)
    except TimeoutError:
        return None


@api.get("/frame-jobs/{job_id}")
async def get_frame_job(
    job_id: str,
    x_worker_token: str | None = Header(default=None),
):
    require_worker_token(x_worker_token)
    try:
        result = get_call_result(job_id)
    except Exception as error:
        return JSONResponse(status_code=200, content={"ok": True, "job": {
            "id": job_id, "status": "failed", "progress": 100,
            "error": str(error)[:500], "frames": [],
        }})
    if result is None:
        return {"ok": True, "job": {
            "id": job_id, "status": "extracting", "progress": 40, "frames": [],
        }}
    return {"ok": True, "job": {
        "id": job_id, "status": "completed", "progress": 100, "frames": [],
        "frameCount": len(result.get("frames", [])),
    }}


@api.get("/frame-jobs/{job_id}/frames")
async def get_frame_job_frames(
    job_id: str,
    x_worker_token: str | None = Header(default=None),
):
    require_worker_token(x_worker_token)
    try:
        result = get_call_result(job_id)
    except TimeoutError:
        return JSONResponse(status_code=409, content={"ok": False, "error": "Frames ainda não estão disponíveis."})
    except Exception as error:
        return JSONResponse(status_code=500, content={"ok": False, "error": str(error)[:500]})
    if result is None:
        return JSONResponse(status_code=409, content={"ok": False, "error": "Frames ainda não estão disponíveis."})
    return {"ok": True, "frames": result.get("frames", [])}


@app.function(
    image=image,
    secrets=[modal.Secret.from_name("vision-craft-worker-secrets")],
    timeout=60 * 60,
    scaledown_window=60,
)
@modal.asgi_app()
def serve():
    return api
