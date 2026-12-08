# Modal serverless worker architecture (implementation-ready design)

## Goal

Run Vision Craft's CPU-heavy FFmpeg work only when a job exists, instead of
paying for an always-on HTTP container. Preserve the current app-facing worker
contract where practical:

- `POST /frame-jobs` returns a job ID.
- `GET /frame-jobs/:id` reports status.
- `GET /frame-jobs/:id/frames` returns extracted frames.
- `POST /render-jobs` returns a job ID.
- `GET /render-jobs/:id` reports clip progress and results.
- `POST /render-jobs/:id/retry` retries failed clips.

## Modal primitives verified against current SDK documentation

- A deployed Modal Function can be looked up by app and function name using
  `modal.Function.from_name(app_name, function_name)`.
- `.spawn(...)` starts a remote invocation without waiting and returns a
  `FunctionCall`.
- `FunctionCall.object_id` is the execution reference to persist server-side.
- `modal.FunctionCall.from_id(call_id)` reconstructs the handle in a later
  request/container.
- `FunctionCall.get(timeout=0)` polls without waiting. The gateway must map a
  not-yet-ready result to a non-terminal job status, not a failure.
- A FastAPI app can be exposed with `@modal.asgi_app()`.

References:
- https://modal.com/docs/sdk/py/latest/Function
- https://modal.com/docs/sdk/py/latest/FunctionCall
- https://modal.com/docs/sdk/py/latest/fastapi_endpoint

## Proposed execution model

1. A lightweight Modal FastAPI gateway authenticates `x-worker-token`, validates
   input, and submits a Modal Function call with `.spawn()`.
2. The gateway returns a job ID plus an opaque Modal FunctionCall ID stored in a
   durable job record. Never use the FunctionCall ID as authorization.
3. A separate Modal Function runs one job in an isolated container, using the
   existing Node.js + FFmpeg code packaged in the worker image.
4. The function returns a compact result manifest and writes frame/clip
   artifacts to durable object storage.
5. Status requests reconstruct the FunctionCall with `FunctionCall.from_id()`
   and poll using `.get(timeout=0)`, or read the durable job record.
6. Artifact endpoints read only completed artifacts and preserve the existing
   response shape.
7. Failed calls become failed jobs with a safe error summary; retries create a
   new function call and retain the app's retry semantics.

## Durable state and artifact storage

A Modal Volume is not a transactional database. Modal requires explicit
`commit()` after writes to make changes durable and visible outside the current
container, and `reload()` before reading changes made by another container.
Concurrent writes to the same files are not a distributed lock.

Preferred approach:
- Use the existing Supabase database for job metadata, if its current schema
  can safely store the Modal FunctionCall ID and lifecycle state.
- Use the existing private Supabase Storage buckets for final artifacts where
  the worker can upload using a scoped server-side credential.
- If a Modal Volume is used for intermediate data, commit after each completed
  job and reload before reads. Do not share one mutable JSON job-store file
  across concurrent containers.
- Keep artifacts immutable and address them by job/frame/clip ID.

Inspect the actual Supabase schema and storage policies before implementation.
Do not assume a new table or service credential exists.

## Execution and resource controls

- Start with one Modal function invocation per frame-extraction job.
- Bound CPU, memory, execution timeout, input size, and concurrent jobs.
- Keep the existing FFmpeg queue only if measurements show it is needed;
  independent function containers otherwise isolate CPU work.
- Do not set `min_containers=1` for the processing function. Allow idle compute
  to scale down.
- A gateway that scales to zero may have cold-start latency. The app already
  polls jobs; its timeout/retry behavior must accommodate this.
- Check current Modal limits and pricing before selecting duration or
  concurrency. The account showed $1 available credit; do not assume conditional
  promotional credits are available.

## API compatibility

- Keep current request and response shapes while changing only the internal
  execution adapter.
- Preserve frame-job idempotency through `requestKey`.
- Preserve clip-level progress and partial failures for render jobs.
- Keep source URLs short-lived and refresh them through the app's existing retry
  path; never persist signed URLs in logs or public responses.
- Keep the existing worker token in Modal Secrets, never in source code.
- Persist FunctionCall IDs server-side; do not expose them as bearer credentials.

## Security requirements before public exposure

- Validate redirect destinations and block private/link-local IP ranges,
  including after every redirect, to prevent SSRF.
- Restrict accepted source URLs to expected Supabase Storage hosts where possible.
- Scope every status and artifact read to an authenticated job.
- Do not put Supabase service-role credentials in client-side code or logs.
- Add tests for duplicate submissions, process termination, retry, concurrent
  jobs, missing artifacts, and stale signed URLs.

## Migration sequence

1. Keep the current always-on prototype un-deployed and non-production.
2. Inspect the current Supabase schema and storage policies.
3. Implement a proof of concept for one frame-extraction job using
   `.spawn()`, a durable result record, and durable artifact storage.
4. Verify submission, polling, completion, retry, and restart behavior.
5. Add render-job execution and partial-clip progress.
6. Integrate the Modal adapter behind a feature flag in the app.
7. Run end-to-end tests with short and long sample videos.
8. Compare measured credit consumption with the Oracle A1 target.
9. Only then consider switching the production worker URL.

## Not yet implemented

This document is a design proposal, not a claim that the serverless adapter is
already implemented or tested. No Modal deployment or paid resource activation
is performed by this repository change.
