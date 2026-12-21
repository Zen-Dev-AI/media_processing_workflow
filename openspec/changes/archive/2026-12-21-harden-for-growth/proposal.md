# Proposal

## Why

A full code review (2026-12-15) found three problems that don't show at demo size. They appear as jobs pile up or as sources get long:

- **The reconciler can stop finding stuck jobs.** Each run checks the 100 open jobs with the oldest `updated_at`. Jobs rightly waiting for review have no deadline and never get a newer `updated_at`, and neither do jobs in a long transcode. Once 100 such jobs exist, every run checks the same 100, finds each run still going, and never reaches a job whose run really ended. That job then shows `running` forever. The query also has no supporting index.
- **`GET /jobs` returns the whole table.** Every job-row change makes every open jobs page refetch it. At a few hundred jobs a day it passes 10,000 rows within a month, and every refetch reads, validates and sends all of them.
- **Long transcodes can fail partway.** FFmpeg reads the source through a signed URL that lasts 5 minutes, while a transcode may run for 60. Any later range request (a seek in a badly interleaved MP4, or a reconnect) gets `403`. All three attempts fail the same way. Making the URL last longer doesn't help: it is signed with the worker role's temporary credentials and stops working when they rotate, which can be as soon as 5 minutes later.

## What Changes

- The reconciler records when it last found an open job's run still going (`jobs.reconciled_at`). It takes the jobs least recently seen alive, so jobs that legitimately wait rotate to the back instead of filling every batch. A partial index serves the query. That column alone sends no live update.
- `GET /jobs` returns one page, newest first: `limit` (default 50, at most 100) and an opaque `cursor`, with `nextCursor` in the response (`null` on the last page). Paging is keyset on `(created_at, id)`, with an index. The jobs page shows the first page and a **Load more** button.
- Preview and HLS transcodes download the source into the attempt's work folder, heartbeating while bytes arrive, and run FFmpeg on that local file. FFmpeg's input is pinned to the demuxer ffprobe found and, for local files, to the `file` protocol. Probe and the thumbnail keep the short-lived signed URL: they finish within 2 minutes.

Out of scope:

- The other review findings: the review `503` that can hide a recorded decision, queued jobs with no run, one shared job-transition helper, progress writes, HLS playlist signing cost, and patching one job into the list cache instead of refetching it.
- Cleaning up stray segments left by a retried HLS rendition.
- Worker disk sizing for a deployed stage. There is no deployed worker yet; the design states what it needs.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `jobs`: "List jobs" returns pages. "Jobs page" loads more on request. "Jobs whose processing run ended are reconciled" gains a scenario: many jobs waiting for review don't stop a stuck job from being reconciled.
- `media-processing`: a new requirement that a transcode does not depend on how long a signed link lasts.

## Impact

- `packages/contracts`: `JobListQuerySchema`, `nextCursor` in `JobListResponseSchema`, `OPEN_JOB_STATUSES`.
- `packages/db`: `jobs.reconciled_at`, indexes `jobs_created_at_id_idx` (replaces `jobs_created_at_idx`) and `jobs_reconcile_due_idx`; migration `0007` also updates `notify_job_changed()`.
- `apps/api`: `GET /jobs` query and paging.
- `apps/worker`: `ReconcileActivities`, `MediaStorage.downloadSource`, `OutputActivities`, `FfmpegMediaTranscoder` input options.
- `apps/web`: the jobs list becomes an infinite query with **Load more**.
- `apps/e2e`: a paging test; `listJobs` reads the first page.
- Docs: `system-design/` 03, 05, 07, 09, 11.
- No IAM change: the worker role already reads source keys.
