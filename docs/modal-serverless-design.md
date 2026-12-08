# Modal serverless worker architecture (design proposal)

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

## Proposed execution model

1. A lightweight Modal HTTP gateway authenticates `x-worker-token`, validates
   input, and submits a Modal Function call with `.spawn()`.
2. Modal returns a FunctionCall ID. The gateway stores a mapping from the
   existing Vision Craft job ID to that Modal call ID and returns HTTP 202.
3. A separate Modal Function runs one job in an isolated container, using the
   existing Node.js + FFmpeg code packaged in the worker image.
4. The job function writes outputs to a Modal Volume or object storage and
   explicitly commits/publishes completed artifacts.
5. Status requests resolve the FunctionCall ID and poll its result, or read a
   durable job record. Frame and clip download endpoints read only completed
   artifacts.
6. Failed function calls become failed jobs with a safe error summary; retries
   create a new function call and retain the app's retry semantics.

Modal documents `.spawn()` as returning a FunctionCall handle that can be
queried later with `.get(timeout=0)` for non-blocking polling. This is a better
fit for asynchronous processing than running a background queue inside an HTTP
web-server process.

## Critical design decisions still required

### Durable job state

A Modal Volume is not a transactional database. Modal requires explicit
`commit()` after writes and `reload()` before reading changes made by another
container. Concurrent writes to the same files are last-writer-wins and are
not a distributed lock. Therefore:

- Do not share a mutable JSON job-store file between concurrent job containers.
- Store immutable per-job records and commit them, or use a transactional
  database for job metadata.
- Keep output artifacts immutable and address them by job/clip ID.
- Consider the existing Supabase database for job metadata and Supabase Storage
  for final clips, after reviewing current schema and service-role access.

### Execution and resources

- Start with one Modal function invocation per frame or render job.
- Bound CPU, memory, execution timeout, input size, and concurrent jobs.
- Keep FFmpeg serialization only if measurements show it is needed; independent
  function containers otherwise isolate CPU work.
- Avoid `min_containers=1` for the processing function so idle compute can scale
  down. A gateway that scales to zero may return a cold-start delay; the app
  already polls jobs, so the delay must be handled.
- Check current Modal limits and pricing before choosing maximum duration or
  concurrency.

### API compatibility

- Keep existing request and response shapes while changing only the internal
  execution adapter.
- Preserve idempotency for frame jobs using `requestKey`.
- Preserve clip-level progress and partial failures for render jobs.
- Keep source URLs short-lived and refresh them through the app's existing retry
  path; never persist signed URLs in logs or public responses.
- Keep the existing worker token in Modal Secrets, never in source code.

### Security and operational requirements

- Validate redirect destinations and block private/link-local IP ranges to
  prevent SSRF before public deployment.
- Do not expose Modal FunctionCall IDs as authorization credentials.
- Ensure all status and artifact reads are scoped to authenticated job IDs.
- Add tests for duplicate submissions, process termination, retry, concurrent
  jobs, missing artifacts, and stale signed URLs.
- Add an explicit cost guard: small maximum concurrency, bounded job duration,
  and no deployment until estimated worst-case and idle costs are reviewed.

## Migration sequence

1. Keep the current always-on prototype un-deployed and non-production.
2. Implement a small proof of concept for one frame-extraction job using
   `.spawn()`, a durable result record, and explicit artifact commit.
3. Verify job submission, polling, completion, retry, and restart behavior.
4. Add render-job execution and partial-clip progress.
5. Integrate the Modal adapter behind a feature flag in the app.
6. Run end-to-end tests with a short sample video and a longer sample video.
7. Compare measured credit consumption with the Oracle A1 target.
8. Only then consider switching the production worker URL.

## Not yet implemented

This document is a design proposal, not a claim that the serverless adapter is
already implemented or tested. No Modal deployment or paid resource activation
is performed by this repository change.
