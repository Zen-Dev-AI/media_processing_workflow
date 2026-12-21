# Tasks

Vertical slice order: contracts, db, worker and API, web, e2e. Only the e2e run in 5.2 needs the AWS `e2e` stage.

## 1. Contracts

- [x] 1.1 `jobs.ts`: `OPEN_JOB_STATUSES` (every status that is not final); `JobListQuerySchema` (`limit` 1–100, default 50; optional `cursor` uuid); `nextCursor` (uuid or null) in `JobListResponseSchema` (D2).

## 2. Database

- [x] 2.1 `schema.ts`: nullable `jobs.reconciled_at`; replace `jobs_created_at_idx` with `jobs_created_at_id_idx` on `(created_at, id)`; add partial index `jobs_reconcile_due_idx` on `greatest(updated_at, reconciled_at)` for open statuses (D1, D2).
- [x] 2.2 Migration `0007_harden_for_growth` (generated), plus `notify_job_changed()` replaced so an update that changes only `reconciled_at` sends nothing (D1).
- [x] 2.3 `job-change-trigger.spec.ts` (PGlite, real migrations): a `reconciled_at`-only update sends nothing; the same column changed with the status still sends `job:<id>`.

## 3. Worker

- [x] 3.1 `ReconcileActivities`: set `reconciled_at` when a job is left unchanged (run still going, or no run); select and order by `greatest(updated_at, reconciled_at)`, with the open-status test as a literal (D1).
- [x] 3.2 `reconcile.activities.spec.ts`: a job found alive moves to the back; 100 jobs found alive don't hide a stuck one; unchanged checks change only `reconciled_at`.
- [x] 3.3 `MediaStorage.downloadSource` and `S3MediaStorage` (one `GetObject` streamed to a file, `onData` per chunk, abortable), with tests on a stubbed client (D3).
- [x] 3.4 `OutputActivities`: preview and HLS download into the work folder (heartbeating at most once a second), then transcode the local file; HLS output goes to `hls/` (D3). Tests: the transcoder gets the local copy, download heartbeats are throttled, a failed download gives `Transcoding failed` and removes the folder.
- [x] 3.5 `FfmpegMediaTranscoder`: input pinned to the probed demuxer (`-f`) and to `file` (transcodes) or `http,https,tcp,tls` (thumbnail). Real-ffmpeg tests: transcodes refuse URLs, the thumbnail refuses local files, and an HLS playlist posing as the source is refused.

## 4. API and web

- [x] 4.1 `GET /jobs` takes `JobListQueryDto`; `JobsService.list` pages by keyset, reading `limit + 1` rows (D2). Tests: paging across same-timestamp jobs, a new job between pages, `400` for bad queries over HTTP.
- [x] 4.2 Web: `listJobs(cursor)` and an infinite `jobsQueryOptions`; the jobs page flattens the pages and shows **Load more** while `nextCursor` is set. Tests: the cursor is sent, and paging stops on a `null` cursor.

## 5. Docs and end to end

- [x] 5.1 Update `system-design/`: the reconciler's rotation and index, list paging and its index, transcodes downloading the source and the pinned input, the trigger exception, and the disk needed per transcode.
- [x] 5.2 Run `pnpm test:e2e` with the `e2e` stage deployed, including the new `GET /jobs paging` test. Done 2026-12-18: 49/49 on the `e2e` stage at `87cc2a3` (add-staging-stage 7.2), which includes this change and the paging test.

## 6. Verification

- [x] 6.1 Run from the repository root: `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`.

## Workflow follow-up

- Archive the change once 5.2 passes, syncing the `jobs` and `media-processing` deltas into `openspec/specs`.
