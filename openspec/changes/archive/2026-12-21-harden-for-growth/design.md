# Design

## Context

See proposal.md (Why) for the problems. The relevant current state:

- **Reconciler.** A Temporal Schedule starts `reconcileJobs` every few minutes. `findUnfinishedJobs` selects open jobs (`queued`, `running`, `awaiting_review`) with `updated_at` older than 2 minutes, oldest first, at most 100. `reconcileJob` describes each run and writes the outcome of ended runs; for a run still going it changes nothing. Only `jobs.created_at` is indexed.
- **Live updates.** `notify_job_changed()` (migrations 0005/0006) runs after every insert or update on `jobs` and `job_steps` and sends `job:<id>` or `steps:<id>`; a `job:` event makes every jobs page refetch the list.
- **Job list.** `JobsService.list()` selects every job, newest first, with no limit. The web page renders them all.
- **Transcodes.** `OutputActivities` signs a 5-minute GET URL for the source and passes it to FFmpeg, which streams it with range requests. Transcode activities have a 60-minute start-to-close timeout and a 60-second heartbeat timeout. The worker's S3 client signs with the worker role's temporary credentials (`fromTemporaryCredentials`, 1-hour sessions, refreshed by the SDK 5 minutes before expiry). A presigned URL stops working when the credentials that signed it expire, whatever its own `X-Amz-Expires` says.

## Goals / Non-Goals

**Goals:**

- Every open job whose run ended is reconciled within a bounded time, however many jobs wait for review.
- The cost of `GET /jobs` and of a list refetch stays flat as jobs accumulate.
- A transcode's success does not depend on how long a signed link or a credential lasts.

**Non-Goals:**

- Reducing how often pages refetch (progress writes, patching one job into the list cache).
- A replacement for offset paging elsewhere: only `GET /jobs` lists unbounded rows today.

## Decisions

### D1. The reconciler rotates by "last seen alive", recorded in `jobs.reconciled_at`

`reconcileJob` sets `reconciled_at = now()` on an open job whenever it leaves it unchanged (the run is still going, or there is no run). `findUnfinishedJobs` selects open jobs where `greatest(updated_at, reconciled_at)` is older than 2 minutes, ordered by that value, then by id. A job is "seen" when it is written or found alive, so a job waiting a week for review is checked, then waits behind every job not yet checked. With N such jobs, each is checked every N/100 runs, and a stuck job is reached within about N/100 runs.

The partial index `jobs_reconcile_due_idx` on `greatest(updated_at, reconciled_at) WHERE status in ('queued', 'running', 'awaiting_review')` serves the query. The query writes the status test as the same literal (not bound parameters), so the planner can prove the partial predicate even with a generic plan.

`notify_job_changed()` skips an update of `jobs` whose only change is `reconciled_at` (it compares the rows as JSON without that key). Otherwise each reconcile check would make every jobs page refetch the list.

Alternatives considered:

- **Bump `updated_at` on a check.** No schema change, but `updated_at` means "the job changed" to clients and the docs, and every check would notify every page.
- **Page through all stale jobs in every run.** No schema change, but with 1,000 jobs waiting for review every run describes 1,000 workflows (about 720,000 calls a day).
- **Leave `awaiting_review` out of the scan.** A run waiting for review can still be terminated by an operator; those jobs would never be reconciled.
- **A separate `job_reconcile_checks` table.** Avoids touching the trigger, but the ordering would need a join, and the index can't span both tables.
- **Ask Temporal's visibility store for closed runs** (`ExecutionStatus != 'Running'`). It moves the scan to Temporal, but depends on advanced visibility and still needs the open jobs from Postgres to match against.

### D2. `GET /jobs` pages by keyset on `(created_at, id)`

Query: `limit` (1–100, default 50) and `cursor`, the id of the previous page's last job. The response adds `nextCursor`: the last job's id when another page follows, else `null`. The API reads `limit + 1` rows to know. The `WHERE` compares `(created_at, id)` with the cursor job's own values read in SQL, so `created_at`'s microseconds never pass through a JavaScript `Date` (milliseconds) and two jobs created in the same millisecond are never skipped. The cursor is a job id, but the contract calls it opaque, so its form can change. `jobs_created_at_id_idx` on `(created_at, id)` replaces the single-column index; Postgres reads it backward for the newest-first order.

The web uses an infinite query. A refetch (an event, or polling while the stream is down) reloads every loaded page in order, each from the fresh page before it, so the pages stay contiguous when new jobs arrive. **Load more** fetches the next page.

Alternatives considered:

- **Offset paging (`?page=3`).** New jobs shift every page, so a user loading more sees repeats, and deep offsets scan all the skipped rows.
- **A cursor of the encoded `(created_at, id)`.** Self-contained, but it must carry microseconds as text and is easy to get subtly wrong. The job id is enough, since jobs are never deleted.
- **A date-range filter instead of paging.** Doesn't bound a busy day.

### D3. Transcodes download the source first; FFmpeg's input is pinned

`MediaStorage.downloadSource(jobId, path, { signal, onData })` streams one `GetObject` of the source key into a file (`S3MediaStorage`: SDK `GetObjectCommand` piped to disk). `OutputActivities` calls it for preview and HLS renditions, into the attempt's work folder (removed afterwards as before), heartbeating at most once a second while bytes arrive. FFmpeg then reads the local file. HLS output goes to its own `hls/` subfolder, so only rendition files get stored.

FFmpeg's input options pin both the protocol (`file` for local copies, `http,https,tcp,tls` for the thumbnail's URL) and the demuxer, with `-f` set to the format name ffprobe recorded (`mov,mp4,m4a,3gp,3g2,mj2` is the demuxer's own name). A crafted source, such as an HLS playlist, can therefore not make FFmpeg open other local files.

Probe and thumbnail keep the signed URL: their activities time out after 2 minutes, inside both the URL's 5 minutes and the credentials' minimum remaining life.

- **Interface:** `MediaStorage` (`MEDIA_STORAGE` token). **Implementation:** `S3MediaStorage`. **Tests:** a real `S3Client` with `send` stubbed, as for the other storage methods; `OutputActivities` tests use a fake that writes a small file.
- **IAM:** none new. The worker role already has `s3:GetObject` on source keys, which signing the URL needed.
- **Disk:** each running transcode holds one source copy (at most 500 MiB, the upload cap) plus its outputs. A deployed worker needs ephemeral storage of about `TRANSCODE_CONCURRENCY × 1.5 GB`.
- **Cost:** the same S3 bytes as before (FFmpeg already read the whole source once per output). A transcode starts a few seconds later, once the download completes.

Alternatives considered:

- **A longer URL lifetime (`createReadUrl(jobId, ttl)`).** Simple, but doesn't work: the URL dies with the temporary credentials that signed it, possibly 5 minutes later.
- **FFmpeg `-reconnect` flags.** They help with a dropped connection, not an expired signature.
- **Long-lived credentials for signing (an IAM user's access key).** Avoids the download, but adds a long-lived secret to rotate, against the stage's role-only design.
- **One FFmpeg pass producing every output.** Reads the source once, but a single failure would fail every output and lose per-step retries and progress.

## Failure modes

- **Reconciler.** If a check fails (Temporal unreachable), `reconciled_at` isn't set, so the job stays at the front and is retried next run. The column is written with the same open-job guard as other writes, so it never touches a final job.
- **Job list.** A malformed `limit` or `cursor` gets `400`. A cursor whose job doesn't exist returns an empty page; jobs are never deleted, so only a hand-made cursor can do that.
- **Download.** A failed or cancelled download fails the attempt with the step's usual short message, `Transcoding failed` (the S3 error goes to the log only), and Temporal retries it as before (3 attempts). A missing source fails the same way, as it did when FFmpeg read it. A download that stalls stops heartbeating, so Temporal notices within 60 seconds.

## Risks / Trade-offs

- **Disk per transcode** → bounded by the upload cap and transcode concurrency; stated for the deployment.
- **Trigger logic now looks at column contents** → covered by trigger tests on PGlite with the real migrations.
- **Jobs pages show 50 jobs at first** → older jobs are one click away; a search or filter is a separate change.

## Migration Plan

Migration `0007` adds the nullable column and both indexes, drops the old index, and replaces the trigger function. It is safe with the old code running: the old code ignores the column, and the old list query still uses an index on `created_at`. Workflow code doesn't change, so runs in flight replay unchanged. A transcode attempt already running finishes with the code it started with.
