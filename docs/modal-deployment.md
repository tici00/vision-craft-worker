# Modal deployment prototype

This is an **experimental deployment path** for the existing Node.js + FFmpeg worker.
It does not replace the Oracle deployment or change the app's worker API contract.

## Important runtime trade-off

The current worker accepts asynchronous jobs and processes them in an in-process
queue. Returning HTTP 202 does not mean the work has moved to a durable external
queue. Therefore this prototype deliberately uses exactly one always-on Modal
container (`min_containers=1`, `max_containers=1`). Scaling the web container to
zero could interrupt an FFmpeg task after the API has accepted it.

An always-on container consumes compute credits even while idle. **Do not deploy
this prototype until its expected credit consumption has been reviewed.** The
workspace currently showed $1 in available credits and $29 conditional on adding
a payment method; do not assume those conditional credits are available. Modal
Model API usage is separate from compute credits.

## Modal resources

- App: `vision-craft-worker`
- Image: built from the repository's existing `Dockerfile`
- Container: 2 CPUs, 4 GiB RAM, one replica
- Modal Volume: `vision-craft-worker-data`, mounted at `/var/data`
- Worker data directory: `/var/data`
- HTTP port: `10000`

**Persistence is not production-ready in this prototype.** Modal Volumes require
explicit commits for writes to become durable and visible outside the container.
The current Node job store writes files but does not call the Modal Volume commit
API. The health endpoint's `persistence.enabled` field only confirms that the
directory is writable; it does not verify that Volume changes have been
committed. Do not rely on this prototype to preserve job state across container
restarts until commit handling and recovery tests are implemented.

Temporary downloads remain under `/tmp/vision-craft`.

## One-time dashboard setup

Create a Modal Secret named `vision-craft-worker-secrets` with:

- `VIDEO_WORKER_TOKEN`: a long random token that matches the app's worker token.

Do not put the token in GitHub, this file, or the Docker image. The app and worker
must use the same token. Do not enable paid Model APIs for this worker; media
processing uses FFmpeg and the existing app-side AI providers.

The Volume is created automatically by the deployment definition if it does not
exist.

## Local deployment (when a trusted computer is available)

Install and authenticate the Modal CLI:

```bash
python -m pip install -r requirements-modal.txt
python -m modal setup
```

From the repository root, deploy:

```bash
modal deploy modal_app.py
```

Then verify the generated Modal URL:

```bash
curl https://YOUR-MODAL-WORKER-URL/health
```

The health response must report `ok: true` and an FFmpeg version. The current
`persistence.enabled` value is only a writable-directory check, not a
durability guarantee.

## Stop / remove

Stop the deployed app from the Modal dashboard when the test is finished so the
always-on container stops consuming compute. Keep the Volume until any needed
job results have been retrieved. Delete the Volume only after confirming that
its contents are no longer needed.

## Current limitations before production

- Single replica only; no horizontal scaling.
- The in-process queue is not a distributed queue.
- Modal Volume commit handling is not implemented; durable persistence is not
  yet guaranteed.
- A container restart can interrupt an active FFmpeg process. Startup recovery
  requires committed job records and a fresh signed source URL.
- The worker's download redirect handling and SSRF protections still need a
  dedicated security review before exposing the endpoint publicly.
- This prototype has not been deployed or runtime-tested against a Modal account.
