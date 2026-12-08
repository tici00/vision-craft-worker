from __future__ import annotations

import os
import subprocess
from pathlib import Path

import modal

APP_NAME = "vision-craft-worker"
DATA_DIR = "/var/data"
PORT = 10000

app = modal.App(APP_NAME)
volume = modal.Volume.from_name("vision-craft-worker-data", create_if_missing=True)
image = modal.Image.from_dockerfile("Dockerfile")

# This first deployment deliberately uses one always-on container.
# The current Node worker runs its asynchronous FFmpeg queue in-process;
# allowing Modal to scale the web container to zero could interrupt jobs
# after the API has already returned HTTP 202.
@app.function(
    image=image,
    secrets=[modal.Secret.from_name("vision-craft-worker-secrets")],
    volumes={DATA_DIR: volume},
    cpu=2,
    memory=4096,
    timeout=60 * 60,
    min_containers=1,
    max_containers=1,
)
@modal.web_server(port=PORT, startup_timeout=90)
def serve() -> None:
    os.environ["PORT"] = str(PORT)
    os.environ["WORKER_DATA_DIR"] = DATA_DIR
    os.environ["TEMP_DIR"] = "/tmp/vision-craft"
    Path(DATA_DIR).mkdir(parents=True, exist_ok=True)
    Path(os.environ["TEMP_DIR"]).mkdir(parents=True, exist_ok=True)

    process = subprocess.Popen(
        ["npm", "start"],
        cwd="/app",
        env=os.environ.copy(),
    )
    if process.poll() is not None:
        raise RuntimeError(
            f"Vision Craft Worker exited during startup (code {process.returncode})."
        )
