# Modal serverless frame-job proof of concept

This is a separate, experimental entrypoint from `modal_app.py`. It scales the
FFmpeg execution function down when idle and does not configure a minimum number
of running containers.

## What this prototype implements

- `POST /frame-jobs`: validates the current request shape and starts one Modal
  Function invocation with `.spawn()`. The returned FunctionCall ID is the
  frame-job ID, so the existing app can persist and poll it as its worker job ID.
- `GET /frame-jobs/:id`: reconstructs the call with
  `modal.FunctionCall.from_id()` and polls it with `get(timeout=0)`.
- `GET /frame-jobs/:id/frames`: returns the bounded JPEG frame payload after
  the function completes.
- `GET /health`: reports the actual FFmpeg executable path.
- The task reuses the worker's existing TypeScript downloader and FFmpeg
  extraction functions; the worker's HTTPS/host/redirect validation therefore
  remains in the execution path.
- The task returns at most 12 frames and rejects results exceeding 6 MiB of
  raw JPEG bytes. The output travels through the Modal FunctionCall result;
  it does not depend on a local container filesystem or an uncommitted Volume.

## Dashboard setup

Create a Modal Secret named `vision-craft-worker-secrets` with
`VIDEO_WORKER_TOKEN` matching the app's existing worker token. No Supabase
service-role key is required or included.

When a trusted computer is available and the cost estimate is approved:

```bash
python -m pip install -r requirements-modal.txt
python -m modal setup
modal deploy modal_serverless_app.py
```

The serverless function has a 2 CPU / 4 GiB memory allocation, a one-hour hard
timeout, and a maximum of four concurrent containers. There is no
`min_containers` setting. These are prototype limits, not a promise of free or
unlimited compute. Do not deploy merely to validate syntax; a deployment can
consume the account's available credits.

## Explicit limitations — not production-ready

- `requestKey` is accepted and validated for request compatibility, but this
  first POC does **not** yet enforce durable idempotency or deduplicate repeated
  submissions across gateway restarts. The existing Node worker does enforce
  request-key deduplication; parity is still required.
- Status is coarse: queued while the call is pending, then completed or failed.
  Intermediate FFmpeg progress is not yet streamed into Supabase.
- Only frame extraction is implemented. Audio extraction and render jobs,
  including partial clip retry semantics, are not implemented here.
- Frame data is returned through the FunctionCall result. The 8 MiB raw-output
  cap is a safety bound; long-term production artifact transport should use
  app-minted short-lived Supabase Storage upload URLs, not a service-role key.
- The Modal FunctionCall ID is an execution reference, not an authorization
  credential. Every endpoint still requires `x-worker-token`.
- The Modal app and task have not been deployed or runtime-tested against the
  user's workspace. CI can validate TypeScript and Python syntax, not remote
  Modal behavior, cold starts, credit consumption, or end-to-end frame parity.

## Acceptance tests before enabling in Vision Craft

1. Submit one short video and verify the existing pipeline can persist the
   returned job ID, poll it, and retrieve the exact frame response shape.
2. Submit the same `requestKey` twice and verify only one execution occurs.
3. Restart the gateway between submission and polling; verify the call remains
   discoverable.
4. Exercise worker-token rejection, untrusted URLs, redirect-to-private-IP,
   stale signed URLs, FFmpeg failure, and result-size overflow.
5. Test concurrency and repeated polling without losing results.
6. Implement durable idempotency, granular progress, and signed artifact upload
   before considering production use.

No Modal deployment, paid resource activation, Supabase schema change, or
production app configuration change is part of this PR.
