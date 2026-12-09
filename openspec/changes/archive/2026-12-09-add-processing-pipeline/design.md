# Design

## Context

See proposal.md (Why) for the motivation and specs/ for the required behaviour. The current state this design builds on:

- **Workflow.** `processJob` (apps/worker) is `markRunning → promoteSource → probeMedia → markSucceeded`. It calls `markFailed` and rethrows on any failure. Workflow code imports only `@temporalio/workflow` and type-only imports: no Zod, I/O or Nest (add-jobs-walking-skeleton D5, D6).
- **Activities.**
  - Activities are Nest providers whose methods are bound into Temporal's activity object.
  - `MediaStorage` (S3) promotes the upload to `jobs/<id>/source` and signs read URLs. `MediaProbe` (ffprobe) reads the signed URL directly.
  - Permanent errors become non-retryable failures typed by the error name.
- **Status writes.**
  - Status writes are guarded `UPDATE`s that never change a final status.
  - They retry for up to 5 minutes (`scheduleToCloseTimeout`) and then give up. A run that ends during an outage leaves its job `running`. That is the "stuck job" gap.
- **Storage keys.** Keys are derived from the job id in `@repo/contracts/uploads` (`uploadKey`, `sourceKey`). Nothing stores keys except `jobs.source_key`.
- **API.** The API reads jobs from Postgres, consumes S3 events from SQS, and starts workflows. Every route requires a bearer token unless it is `@Public()`.
- **IAM.**
  - ApiRole has no access to the long-term bucket.
  - WorkerRole may `PutObject` and `GetObject` under `jobs/*` but never delete.
  - The dead-letter queue exists (10 receives, 14 days); no role may touch it.
- **Web.**
  - The jobs page polls `GET /jobs` every 2 s.
  - Pages for signed-in users live under `pages/_signed-in/`.
  - The `api` ky client adds the bearer token and refreshes on 401.
- **Local tools.** FFmpeg 9.1 (gyan.dev full build) is installed with ffprobe on the dev machine, with `libx264` and `aac`.

## Goals / Non-Goals

**Goals:**

- A fixed, explicit step graph shared by worker, API and web, so the graph on the page is the graph the workflow runs.
- Step progress, attempts and errors visible from Postgres alone. The API never reads Temporal history.
- CPU-heavy work bounded per worker, so the pipeline behaves predictably under the later k6 load tests.
- Every external service behind an interface, with unit tests offline as today.

**Non-Goals:**

- Workflow versioning (patching) for in-flight runs. Dev runs are short; see Migration Plan.
- Splitting the worker into separate processes per queue. The deploy change can do that without code changes (D6).
- Choosing the best encoding settings. The settings in D5 are reasonable defaults, not tuned.

## Decisions

### D1. A fixed step graph in `@repo/contracts/steps`

A new, Zod-free module `packages/contracts/src/steps.ts` (export `./steps`) defines:

- `STEP_NAMES`: `promote`, `probe`, `thumbnail`, `preview`, `hls_360p`, `hls_720p`, `hls_1080p`, `hls_playlist`, `qc_review`, in step order.
- `STEP_EDGES`: `[from, to]` pairs (`promote→probe`, `probe→` each output step, each `hls_*` rendition → `hls_playlist`, and `thumbnail`, `preview` and `hls_playlist` → `qc_review`).
- `HLS_RENDITIONS`: name, target height, video bitrate.
- Step labels for the UI.

The Zod schemas (`StepSchema`, `JobDetailSchema`) live in `jobs.ts` and reuse these constants. The workflow imports `@repo/contracts/steps` at runtime (it has no Zod, so it is safe in the workflow sandbox). The API and web import the schemas.

- **Why:** one definition drives the workflow's order, the records created at start, the API's ordering and the React Flow nodes and edges. A test asserts that every edge refers to known steps and that the graph has no cycles.
- **Alternative:** derive the graph from Temporal's event history (scheduled activities). **Rejected:** the API would read and interpret history, it cannot show `pending` or `skipped` steps that never ran, and it would couple the UI to the workflow's internals.
- **Alternative:** a dynamic graph (one HLS step per rendition actually needed). **Rejected:** the graph would change shape per job, and `skipped` already says "not needed here" while keeping the graph stable.

### D2. A `job_steps` table; outputs derive from keys, not a table

```
job_steps
  job_id        uuid  FK jobs.id ON DELETE CASCADE
  name          text  (one of STEP_NAMES)
  status        text  pending | running | succeeded | failed | skipped
  attempt       integer  default 0
  progress      smallint null (0-100, transcode steps only)
  started_at    timestamptz null
  completed_at  timestamptz null
  error_message text null
  updated_at    timestamptz
  PRIMARY KEY (job_id, name)
```

- **Output keys.** Output keys are derived from the job id like `sourceKey`, all under `jobs/<id>/outputs/`. New helpers in `@repo/contracts/uploads`:
  - `outputs/thumbnail.jpg`
  - `outputs/preview.mp4`
  - `outputs/hls/master.m3u8`
  - `outputs/hls/<rendition>/index.m3u8` with segments `outputs/hls/<rendition>/segment_00000.ts`
- **Content type.** The preview's content type is stored on the S3 object (`video/mp4`, or `audio/mp4` for audio-only), and the API returns it from the job's metadata (no video stream means audio).
- **Review.** The QC decision (D13) is stored on `jobs`: `review_decision` (`approve` | `reject`), `review_note`, `reviewed_at` and `reviewed_by` (uuid, FK `users.id` `ON DELETE SET NULL`), in the same migration.
- **Existence.** An output exists exactly when its step `succeeded`, so the API needs no `HeadObject` and no outputs table.
- **Why the `outputs/` prefix:** it gives IAM a clean boundary. The API may read `jobs/*/outputs/*` but not `jobs/*/source` (D7, spec "The API has least-privilege access").
- **Alternative:** a `job_outputs` table with keys, sizes and content types. **Rejected:** every key is derivable, and step status already says whether the file exists. A second source of truth adds writes that can disagree.
- **Alternative:** a `steps` jsonb column on `jobs`. **Rejected:** concurrent output steps would update the same row and the same JSON document. Per-row updates are simpler and race-free, and the guard (D3) is a plain `WHERE`.

### D3. Who writes step records

- **At start.** `markRunning(jobId)` also inserts the 9 step rows as `pending` (`ON CONFLICT DO NOTHING`), in one transaction with `queued → running`.
- **During a step.** Each step activity wraps its work in `StepRecorder.run(jobId, step, fn)` (a worker provider):
  - **At the start of each attempt:** `status = running`, `attempt = Context.current().info.attempt`, `started_at` kept from the first attempt. A previous attempt's `error_message` is kept (spec "Step retried after an error").
  - **On success:** `succeeded`, `completed_at`, `progress = 100` for transcode steps, `error_message = null`.
  - **On error:** it records the short message and rethrows. The status stays `running`, because only Temporal knows whether another attempt follows.
- **From the workflow.**
  - `markStepFailed(jobId, step, message)` once an activity has failed for good.
  - `markStepsSkipped(jobId, steps)` for skipped steps.
- **Guards.** Every step write is guarded: a step that is `succeeded`, `failed` or `skipped` never changes. The same holds when the job itself is final, so a late retry cannot reopen a finished job.
- **Why:** retries happen inside Temporal, invisible to workflow code. Only the activity sees each attempt, so the activity records it. The final failure is only known to the workflow, so the workflow records it.
- **Alternative:** status activities around every step (`markStepRunning`, run step, `markStepSucceeded`). **Rejected:** it triples the activity count and still cannot record the attempt number or per-attempt errors.
- **Alternative:** Temporal interceptors that record every activity. **Rejected:** more magic than this needs, and the recorder needs the job id and step name, which an interceptor would have to dig out of the arguments.

### D4. The workflow: promote, probe, then outputs with `allSettled`

```
markRunning
promote                                  (main queue)
probe        -> stores metadata on the job (main queue)
plan = planOutputs(metadata)             (pure function, no I/O)
markStepsSkipped(plan.skipped)
allSettled( thumbnail        (main queue)
          , preview          (transcode queue)
          , hls_360p/720p/1080p (transcode queue) )
hls_playlist after the renditions settle (main queue), or skipped if none succeeded
any output step failed -> skip qc_review, markFailed("<step>: <message>"), throw ApplicationFailure (non-retryable)
else -> markAwaitingReview, then wait for the submitReview Update (D13)
        approve -> markReviewed: job succeeded, qc_review succeeded; return { status: 'succeeded' }
        reject  -> markReviewed: job rejected,  qc_review failed "Rejected: <note>"; return { status: 'rejected' }
```

- **Metadata.** `probeMedia` now stores the metadata on the job itself (guarded `UPDATE ... WHERE status = 'running'`), so `markSucceeded(jobId)` no longer takes it (spec "Metadata before the job ends").
- **`planOutputs`** (in `apps/worker/src/workflows/plan.ts`, unit-tested without Temporal) decides the skipped steps:
  - no video stream: `thumbnail`, all HLS steps and `hls_playlist` are skipped;
  - otherwise a rendition is skipped when its target height is greater than the source height, except `hls_360p`.
- **Failures.**
  - If `promote` or `probe` fails, the remaining steps are marked `skipped` and the job fails with that step's message, as today.
  - Output-step failures are collected after `allSettled`. The first failure in `STEP_NAMES` order becomes the job's error message, prefixed with the step name (spec "Failed processing").
- **Why `allSettled`:** the spec requires the other outputs to finish when one fails. `Promise.all` would reject on the first failure and leave the other activities running unobserved.
- **Why still throw on failure:** a failed job then shows as a failed run in the Temporal UI, as today. The run's failure message equals the job's error message, which the reconciler (D10) relies on.
- **Why a rejection completes the run:** a rejection is a decision, not an error. The run completes and returns `{ status: 'rejected' }`, which the reconciler reads (D10).

### D5. FFmpeg behind a `MediaTranscoder` interface

A new worker interface, `MEDIA_TRANSCODER` / `MediaTranscoder`, has three methods:

- `thumbnail(sourceUrl, outFile, metadata)`
- `preview(sourceUrl, outFile, metadata, onProgress)`
- `hlsRendition(sourceUrl, outDir, rendition, metadata, onProgress)`

Its implementation is `FfmpegMediaTranscoder`, which spawns `FFMPEG_PATH` (default `ffmpeg`).

- **Input:** ffmpeg reads the source through a signed URL, as ffprobe does today. Nothing is downloaded first.
- **Output:**
  - Files are written to a per-attempt temp directory (`os.tmpdir()/media-worker/<jobId>/<step>-<attempt>`), deleted in `finally`.
  - They are uploaded with `MediaStorage.putOutputFile(key, path, contentType)`, which uses `@aws-sdk/lib-storage` `Upload` (multipart for large files).
  - HLS segments are uploaded before their playlist, so a playlist never points at missing segments.
- **Settings:**
  - **Thumbnail:**
    - one frame at 10% of the duration (0 for very short files);
    - `scale='min(640,iw)':-2`, `-q:v 3`;
    - JPEG.
  - **Preview, video:**
    - `libx264 -preset veryfast -crf 23`;
    - `scale=-2:'min(720,ih)'`;
    - `-c:a aac -b:a 128k`;
    - `-movflags +faststart`.
  - **Preview, audio-only:** `-vn -c:a aac -b:a 128k -f mp4`.
  - **HLS rendition:**
    - `scale=-2:'min(H,ih)'` with H = 360, 720 or 1080;
    - `libx264` at 800k, 2800k or 5000k (`maxrate` ×1.07, `bufsize` ×1.5);
    - key frames forced every 6 s (`-force_key_frames expr:gte(t,n_forced*6)`);
    - `-c:a aac -b:a 128k`;
    - `-hls_time 6 -hls_playlist_type vod`;
    - MPEG-TS segments.
  - **Master playlist:**
    - written by the `hls_playlist` activity, not by ffmpeg;
    - one `#EXT-X-STREAM-INF` per succeeded rendition, with `BANDWIDTH` (video + audio bitrate) and `RESOLUTION` (computed from the source aspect ratio and the rendition height);
    - each entry is a relative URI `<rendition>/index.m3u8`.
- **Progress:**
  - `-progress pipe:1 -nostats` prints `out_time_us`, which divided by the duration gives the percentage.
  - The activity heartbeats on every progress line, throttled to once a second.
  - It writes `progress` to the step row at most every 2 s (spec: at least every 5 s).
- **Errors:**
  - ffmpeg exiting non-zero is a retryable error, with message `Transcoding failed` (`Could not create the thumbnail` for the thumbnail). The last stderr lines go to the worker log, not the message (spec: no internal details).
  - A missing binary (`ENOENT`) is non-retryable, with message `Media tools are not available on the worker`.
- **Unit tests:**
  - A fake `MediaTranscoder` writes small files.
  - `FfmpegMediaTranscoder` is tested against the real ffmpeg with `test-fixtures/media`, like the ffprobe tests. The source is served over a local HTTP server, and ffprobe checks the dimensions and codecs of what it produced.
- **Alternative:** a managed transcoder (AWS Elemental MediaConvert). **Rejected for now:**
  - it costs money per minute;
  - it needs IAM pass-role and job polling;
  - it would make the worker's transcode activities thin wrappers, so there would be less to learn about Temporal activities.

  The interface keeps that door open for the deploy change.

- **Alternative:** download the source to disk first. **Rejected:** ffmpeg streams from a signed URL fine, and the HLS steps would download the same file three times in parallel.

### D6. A transcode task queue with a concurrency limit

`preview` and the three HLS rendition steps run on a second task queue, named after the main one with `-transcode` appended (`media-processing-transcode`; e2e gets `media-processing-e2e-transcode`). The name is derived by `transcodeTaskQueue()` in `@repo/contracts/processing` rather than configured: workflow code cannot read settings, so the workflow derives it from its own run's queue, and the worker derives it from `TEMPORAL_TASK_QUEUE`.

- **Worker:** a second `Worker` in the same process polls it with `maxConcurrentActivityTaskExecutions = TRANSCODE_CONCURRENCY` (default 2) and registers activities only.
- **Main queue:** `promote`, `probe`, `thumbnail`, `hls_playlist`, status writes and the reconciler run on the main queue as today.
- **Timeouts and retries:**

| Activities     | `startToClose` | `heartbeatTimeout` | Retries                  |
| -------------- | -------------- | ------------------ | ------------------------ |
| Transcode      | 60 min         | 60 s               | 3 attempts, from 5 s, ×2 |
| Thumbnail      | 2 min          | none               | 3 attempts               |
| `hls_playlist` | 1 min          | none               | 5 attempts               |

`scheduleToStart` is unbounded: a step waits for a free slot and stays `pending` until it starts.

- **Why:** with one queue and the SDK's default concurrency, ten uploads would start forty ffmpeg processes at once. A separate queue bounds CPU use without slowing status writes and probes. It is also the knob the k6 tests will turn.
- **Alternative:** one queue with a lower `maxConcurrentActivityTaskExecutions`. **Rejected:** status writes and probes would queue behind long transcodes.
- **Alternative:** a separate worker process for transcodes. **Deferred:** the code already separates the queues, so the deploy change can run two ECS services from one image by configuration.

### D7. Delivering outputs: signed links, and the API serves HLS playlists

**API interface.** A new interface, `OUTPUT_STORAGE` / `OutputStorage`:

- `signReadUrl(key, ttlSeconds)`;
- `readText(key)` for playlists.

Its S3 implementation is `S3OutputStorage`, which reads the bucket name from a new API setting, `MEDIA_BUCKET` (written by `pnpm infra:env` and the e2e setup), and refuses any key outside `jobs/*/outputs/`. Unit tests fake it, and the S3 implementation is tested with a stubbed `S3Client.send`, as the existing storage classes are.

**`GET /jobs/:id`:**

- returns thumbnail and preview links signed for 1 hour;
- returns the HLS master playlist as an API path, `/jobs/<id>/hls/master.m3u8`, only if `hls_playlist` succeeded.

**HLS routes**, both requiring sign-in:

- `GET /jobs/:id/hls/master.m3u8` returns the stored master playlist unchanged. Its entries are relative, so a player resolves them to the next route.
- `GET /jobs/:id/hls/:rendition/index.m3u8` reads the rendition playlist and replaces each segment URI line with a link signed for 1 hour.

Both answer with:

- `Content-Type: application/vnd.apple.mpegurl`;
- `Cache-Control: no-store` (the body contains signed links);
- `404` unless `hls_playlist` succeeded and `:rendition` is one of the job's succeeded renditions.

The 404 comes from the step records, so the API needs no `s3:ListBucket`. Without it, S3 answers a missing key with 403, which the API never sees because it checks the steps first.

**Why rewrite playlists:** a signed link signs one key. A player resolves segment URIs relative to the playlist and drops the signature, so a signed playlist link alone cannot play.

- **Alternative:** serve segments through the API. **Rejected:** all video bytes would pass through Node, the wrong load profile for the k6 tests.
- **Alternative:** signed links baked into the playlists at write time. **Rejected:** they would expire while the files stay.
- **Alternative:** CloudFront signed cookies. **Deferred** to the deploy change, which adds CloudFront.

**Web.**

- **HLS player:** hls.js plays the stream. Its `xhrSetup(xhr, url)` adds `Authorization: Bearer` only when the URL starts with the API's URL. S3 rejects a signed-URL request that also carries an `Authorization` header (the e2e suite hit this in add-authentication).
- **Token freshness:** before creating the player, the page makes sure the session has a fresh access token. VOD playlists are fetched once at load.
- **Other outputs:** the thumbnail and preview use plain `<img>` and `<video>`/`<audio>` elements, which need no CORS.

**IAM and CORS, ApiRole:**

| Statement        | Actions        | Resource                          |
| ---------------- | -------------- | --------------------------------- |
| `ReadJobOutputs` | `s3:GetObject` | `<media bucket>/jobs/*/outputs/*` |

A signed link works only while the signer may perform the action, so this is what makes the links valid. The source key stays denied.

**IAM and CORS, the long-term bucket:**

- a CORS rule allows `GET` and `HEAD` from the stage's web origin, with allowed header `Range`, because hls.js fetches segments with XHR;
- other origins get no CORS headers.

`pnpm infra:check-access` gains two checks:

- the API may get an output key and is denied the source key;
- the API is denied `PutObject` in the long-term bucket.

### D8. `GET /jobs/:id` and the job contract

`JobDetailSchema` is `JobSchema` plus:

```
steps:   StepSchema[]                 // name, status, attempt, progress|null, startedAt|null, completedAt|null, errorMessage|null
outputs: { thumbnailUrl: string|null,
           preview: { url, contentType } | null,
           hlsMasterPath: string|null }   // API-relative, e.g. /jobs/<id>/hls/master.m3u8
```

`JobSchema` itself (so the list has it too) gains `review: { decision, note|null, reviewedAt } | null`, and `JOB_STATUSES` gains `awaiting_review` (not final) and `rejected` (final). The reviewer's id is stored but not returned: the app has one user.

- **Response:** wrapped as `JobDetailResponseSchema { job }`.
- **Not found:**
  - an id that is not a UUID gets `404`, like an unknown id, so ids are not validated with Nest's `ParseUUIDPipe`, which would give `400`;
  - jobs from before this change have no step rows: `steps: []` and all outputs null.
- **Step order:** steps are returned in `STEP_NAMES` order, regardless of row order.

### D9. The job page with React Flow

Route `pages/_signed-in/jobs/$jobId/index.tsx`, with page-only code in its `components/` and `lib/` folders.

- **Data:**
  - `jobDetailQueryOptions(id)` polls every 2 s while the job is `queued` or `running` and stops once it is final (`refetchInterval` as a function of the data).
  - A 404 shows "Job not found".
- **Graph:**
  - **Nodes and edges:** `@xyflow/react`, with nodes and edges built from `STEP_NAMES` and `STEP_EDGES`.
  - **Layout:** fixed, in five columns: promote, probe, the five output steps stacked, `hls_playlist`, then `qc_review`. Positions come from a small layout constant, not an auto-layout library, because the graph never changes shape. The app's content column widens from `max-w-2xl` to `max-w-5xl` so the graph is readable without zooming out.
  - **Node content:** a custom node type shows the label, a status badge, the attempt when above 1, a progress bar while running, and the error message when failed.
  - **Interaction:** dragging, connecting and selecting are off; `fitView` on load. React Flow 13 has no `colorMode` prop: its stylesheet uses CSS `light-dark()` and follows the page's color scheme.
  - Version 13 is newer than the versions this design was written against, so the spike checks the current API and CSS import (D12).
- **Media:**
  - thumbnail `<img>`;
  - preview `<video controls>`, or `<audio controls>` when the content type is `audio/*`;
  - HLS player component (D7).
- **Review panel:** while the job is `awaiting_review`, the page shows the metadata and the HLS player (the preview player for audio-only jobs), an Approve button, and Reject with a required note (D13). After a decision it shows the decision, the note and when it was made. Approve and Reject are the only controls that change a job.
- **Polling:** `awaiting_review` is not final, so the page keeps polling while it waits; a decision made in another tab shows up.
- **Jobs table:** the filename becomes a `<Link to="/jobs/$jobId">`. The e2e test "no controls" changes to allow exactly that link (spec "No controls to change jobs").
- **Why React Flow:** the user chose it. It renders custom React nodes, so the step card is ordinary Tailwind and shadcn markup, and it handles zoom and pan.

### D10. Reconciling stuck jobs with a Temporal Schedule

**Status writes retry until they succeed.** The status activities drop `scheduleToCloseTimeout` and keep `maximumInterval: 30s`, so a database outage only delays a write. This removes the main cause of stuck jobs.

**The reconciler covers what remains:** runs terminated, reset or timed out from outside.

- **Schedule:** the worker creates (or updates) a Temporal Schedule, `reconcile-jobs-<task queue>`, at startup (one per task queue: the e2e suite's worker shares the Temporal server with dev's, and a shared id would let one take over the other's Schedule):
  - every `RECONCILE_INTERVAL` (default `2m`; a number and `s`, `m` or `h`);
  - overlap policy `SKIP`;
  - if it already exists (`ScheduleAlreadyRunning`), its spec, action and policies are updated and its paused state is kept;
  - it starts the `reconcileJobs` workflow on the main queue.
- **Finding jobs:** the workflow calls `findUnfinishedJobs()`: ids of jobs `queued`, `running` or `awaiting_review` with `updated_at` older than 2 minutes, at most 100. A job waiting for review has a `RUNNING` run, so it is left alone however long it waits.
- **Reconciling a job:** for each job, `reconcileJob(jobId)` describes the run with a Temporal `Client`. The worker opens a client `Connection` next to its `NativeConnection`. Then:

| Run status                            | What the reconciler does                                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `RUNNING`, or not found               | Nothing (spec "Jobs with no run SHALL be left unchanged")                                                                  |
| `COMPLETED`                           | The run's result: `succeeded`, or `rejected` with the review note                                                          |
| `FAILED`                              | `failed` with the run's failure message (read from `handle.result()`'s `WorkflowFailedError` cause), cut to 500 characters |
| `TERMINATED`, `TIMED_OUT`, `CANCELED` | `failed` with `Processing ended unexpectedly`                                                                              |

Then its `running` steps become `failed` with the same message and its `pending` steps become `skipped`. These writes use the same guards (D3).

- **One job at a time:** `reconcileJobs` calls `reconcileJob` for each id in turn; a job whose check fails is counted and left for the next run.
- **Testing:** the activities are tested against real runs on the time-skipping test server (test-only workflows that wait, complete, or fail) and PGlite.
- **Why a Temporal Schedule:** it is durable, runs once per interval however many workers run, and appears in the Temporal UI, which suits the learning goal.
- **Alternative:** `@nestjs/schedule` cron in the API. **Rejected:** every API instance would run it, and the API would need a second Temporal concern.
- **Alternative:** a database-only timeout (fail jobs running longer than X). **Rejected:** a long transcode is not stuck, and only Temporal knows whether the run ended.

### D11. Set-aside events: SQS `StartMessageMoveTask`

**API interface.** A new interface, `SET_ASIDE_EVENT_QUEUE` / `SetAsideEventQueue`, with four methods (`latestMove()` reads the newest `ListMessageMoveTasks` result for the listing's `move` field):

- **`count()`:** `GetQueueAttributes`, `ApproximateNumberOfMessages`.
- **`peek(max)`:** `ReceiveMessage` with `VisibilityTimeout=0`, `WaitTimeSeconds=1` and the `ApproximateFirstReceiveTimestamp` and `ApproximateReceiveCount` attributes.
  - Up to 3 calls, de-duplicated by `MessageId`, until it has `min(count, 10)` messages. With `VisibilityTimeout=0`, one call can return the same message several times (D12).
  - Each peek raises the message's `ApproximateReceiveCount`, so the page labels it "times received (including views)".
  - The S3 event body is parsed with the existing `parseS3Message` for the upload key.
  - Messages are never deleted, so the queue is unchanged (spec "after listing, the dead-letter queue still holds both events").
- **`startRedrive()`:** `StartMessageMoveTask` from the DLQ to the upload event queue, both named explicitly. Without a destination SQS returns each message to the queue it was dead-lettered from, and fails with `CouldNotDetermineMessageSource` for messages that were sent to the DLQ directly (D12). Before starting, `ListMessageMoveTasks` is checked; a `RUNNING` task means `409`.

Its implementation is `SqsSetAsideEventQueue`. Both queue ARNs are derived from their URLs (`https://sqs.<region>.amazonaws.com/<account>/<name>` gives `arn:aws:sqs:<region>:<account>:<name>`), so no extra permission is needed to look them up. Unit tests use a fake, and a stubbed `SQSClient` for the SQS class.

- **Routes:** `GET /ingestion/set-aside-events` returns `{ count, events[], move: { status, movedCount } | null }`; `POST .../redrive` returns `202`.
- **Redriven events** reach the normal consumer and are handled idempotently (one job per upload), so a redrive after an outage creates the missing jobs and changes nothing for jobs that exist.
- **Web:** a "Set-aside events" page (`pages/_signed-in/set-aside-events/`), linked from the header. It polls every 5 s while a move is running.

**IAM, ApiRole:**

| Statement                         | Actions                                                                                                                     | Resource               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `InspectAndRedriveSetAsideEvents` | `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:GetQueueAttributes`, `sqs:StartMessageMoveTask`, `sqs:ListMessageMoveTasks` | the DLQ                |
| `ReturnSetAsideEvents`            | `sqs:SendMessage`                                                                                                           | the upload event queue |

`StartMessageMoveTask` runs as the caller and needs delete on the source and send on the destination. A side effect: the API can now send messages to its own upload event queue. That is acceptable because the API is that queue's only consumer, and it handles any event idempotently. `pnpm infra:check-access` no longer checks that a send is denied; it checks that a send to the dead-letter queue is. The spike ran it with the developer's credentials; `pnpm infra:check-access` confirms the set above is enough for the ApiRole (task 4.2).

- **Settings:** a new API setting, `INGEST_DLQ_URL`, synced from the stack output `IngestDlqUrl` (already exported) by `pnpm infra:env`.
- **Alternative:** a hand-written redrive (receive from the DLQ, send to the queue, delete). **Rejected:** SQS has done this natively since 2023, and the hand-written loop has its own duplicate and loss windows.
- **Alternative:** a CLI script instead of a page. **Rejected:** the user wants fullstack practice, and the page is small.

### D13. The QC review gate: a Workflow Update

When every output step that ran has succeeded, the workflow sets the job to `awaiting_review` and its `qc_review` step to `running`, then waits until a person approves or rejects it. Waiting costs nothing: the run sleeps in Temporal for as long as it takes.

- **How a decision arrives:** `POST /jobs/:id/review` with `{ decision: 'approve' | 'reject', note? }` (a contract schema; `note` is up to 1000 characters and required to reject). The API calls the run's `submitReview` **Workflow Update** with `executeUpdate`, passing the signed-in user's id, and answers `200` with the job once the workflow has stored the decision.
- **The Update's validator** runs before anything is recorded and refuses, with a typed `ApplicationFailure`:
  - `NotAwaitingReview` when the outputs are still being made or a decision was already accepted, which the API maps to `409`;
  - `NoteRequired` for a rejection without a note, mapped to `400` (the API's Zod check normally catches it first).
- **The Update's handler** records the decision through the `markReviewed` activity (guarded: only from `awaiting_review`), then returns. The workflow then completes, returning `{ status, note }`.
- **Testing the gate:** the validator's rules are a pure function, `reviewRefusal()`, tested without a server. The workflow tests await gate runs on a client that does not skip time: awaiting a result on the time-skipping client lets the test server jump forward whenever the run is idle, and a run idle at the gate has no timer, so it would jump to the run's timeout and later Updates would find no run.
- **Ordering:** the workflow opens the gate just before calling `markAwaitingReview`, because the API may see `awaiting_review` in Postgres as soon as that activity writes it, before the workflow has processed the activity's completion. A decision that arrives in that gap is accepted, and its handler waits until the status write has finished before calling `markReviewed`. The workflow tests cover this.
- **Errors at the API:**
  - an unknown job is `404`;
  - a run that already completed (`WorkflowNotFoundError`, "workflow execution already completed") is `409`;
  - Temporal unreachable is `503` with `Could not record the review, try again`.
- **Why an Update, not a Signal:** a Signal is fire-and-forget. The API could not tell the user that the job was not awaiting review or that the decision was stored, and two quick clicks could both be "sent". An Update is validated and answered by the workflow itself, so the API's response is the workflow's answer.
- **Alternative:** the API writes the decision to Postgres and the workflow polls for it. **Rejected:** polling in a workflow wastes history, and the database would be deciding workflow state behind Temporal's back.
- **No deadline:** a job can wait for review indefinitely (the user chose a gate without a timeout). Adding one later is a `condition(..., timeout)` in the workflow.

### D12. Spike first

A throwaway spike checks the five unknowns before building:

1. **HLS end to end:**
   - ffmpeg 9.1 produces `clip.mp4` HLS at 360p;
   - the files are uploaded to the dev media bucket;
   - a rewritten rendition playlist with signed segment links, served from a local endpoint, plays in Chromium with hls.js, given the bucket CORS rule.
2. **React Flow 13:** the package name, the CSS import and the custom-node API under Vite 8, Tailwind 4 and React 19 SPA mode.
3. **`StartMessageMoveTask`:**
   - the minimal permissions as the ApiRole;
   - how long a move of 2 messages takes;
   - what `ListMessageMoveTasks` reports.
4. **Temporal Schedules** in TypeScript SDK 1.27: create or update at startup, and reading a failed run's message from `describe()` and `result()`.
5. **Progress:** the `-progress` output of ffmpeg 9.1 (`out_time_us` field name, final `progress=end`).
6. **Workflow Update** (added with D13): a validator refusing an Update, an accepted Update, and an Update after the run completed.

Results are recorded here. If 1 fails (for example, CORS or signed links do not work with hls.js), stop and revisit D7 with the user.

**Spike results (task 1.1, 2026-12-08; FFmpeg 9.1, hls.js 1.7.5, @xyflow/react 13.0.3, Temporal TypeScript SDK 1.27.0):** all six checks passed. Two findings changed the design (D11).

1. **HLS end to end:**
   - The D5 rendition command turned `clip.mp4` into a 320x240 H.264/AAC VOD rendition. Because of `min(360,ih)` it was not upscaled.
   - Segment numbering starts at `segment_00000.ts`.
   - With the segments in the dev media bucket under `jobs/<id>/outputs/hls/360p/`, a page on `http://localhost:3000` played to the end with hls.js. The playlist came from a local endpoint that answered 401 without a bearer header and rewrote each segment line into a link signed for 1 hour.
   - hls.js sent `Authorization` only to the endpoint (the `xhrSetup` rule in D7); the S3 segment requests carried none.
   - With the bucket's CORS rule removed, every segment request failed with `fragLoadError`. The rule is required.
   - The only other hls.js event was `bufferSeekOverHole`, a harmless skip over a tiny gap at the start.
2. **React Flow 13:**
   - Same package and API shape as version 12: `ReactFlow`, `Handle`, `Position`, `NodeProps<Node<Data, 'type'>>`, `nodeTypes`, and the `nodesDraggable`, `nodesConnectable` and `fitView` props.
   - The CSS is `@xyflow/react/dist/style.css`.
   - A custom step node compiled in `apps/web` with TypeScript 7 and React 19. Rendering is checked in task 7.2.
3. **`StartMessageMoveTask`** (developer credentials):
   - Moving without a destination failed with `CouldNotDetermineMessageSource` for messages sent straight to the DLQ. With the upload event queue as an explicit destination, 2 messages moved in about 4 s.
   - A second start right after was accepted, because the first had already finished. A running move is rarely observable, so the 409 is unit-tested.
   - `ReceiveMessage` with `VisibilityTimeout=0` returned the same message 3 times in one call and raised its receive count each time.
   - `ApproximateNumberOfMessages` read 0 right after sending, and 2 a few seconds later.
4. **Temporal:**
   - **Failed run:** a run failed with `ApplicationFailure.create({ message: 'preview: Transcoding failed' })` gave `WorkflowFailedError` from `result()` with `cause.message` equal to that text, and `describe()` status `FAILED`.
   - **Schedule:** `client.schedule.create()` for an existing id threw `ScheduleAlreadyRunning`; `getHandle(id).update()` then applied the new spec. `describe()` showed overlap `SKIP` and the 2-minute interval.
5. **Progress:**
   - `-nostats -progress pipe:1` prints `key=value` blocks about every 0.5 s, each ending in `progress=continue`, and a final block ending in `progress=end`.
   - `out_time_us` is in microseconds. `out_time_ms` also holds microseconds (an FFmpeg quirk), so the code reads `out_time_us`.
   - A 20-second 1080p clip became a 1280x720 preview in 0.9 s on this machine.
6. **Workflow Update:**
   - A validator throwing for "reject without a note" made `executeUpdate` throw `WorkflowUpdateFailedError` with that message, and nothing was recorded.
   - A valid Update returned the handler's value, and the workflow completed with its result.
   - An Update sent after completion threw `WorkflowNotFoundError` ("workflow execution already completed").

## Failure modes

| Situation                                                     | What is retried                                                             | Job outcome                                                                                                         | What the user sees                                            |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Upload gone before promote                                    | Nothing (non-retryable `SourceMissing`)                                     | `failed`, `promote: Uploaded file is no longer available`; output steps `skipped`                                   | Job page: `promote` failed with the message                   |
| Not media                                                     | Nothing (`UnsupportedMedia`)                                                | `failed`, `probe: Unsupported media: ...`; output steps `skipped`                                                   | As today, prefixed with the step                              |
| ffmpeg fails on one output (corrupt stream)                   | 3 attempts with backoff; each attempt's error is recorded                   | Other outputs finish; job `failed`, `<step>: Transcoding failed`                                                    | Graph: that step failed; the other outputs play               |
| ffmpeg missing                                                | Nothing (non-retryable)                                                     | Every ffmpeg step `failed`; job `failed`, `thumbnail: Media tools are not available on the worker` (first in order) | Error on each step                                            |
| Worker crashes mid-transcode                                  | Heartbeat timeout (60 s), then a new attempt from scratch in a new temp dir | Unaffected                                                                                                          | Attempt 2 on the step                                         |
| S3 upload of an output fails                                  | The activity attempt fails and is retried                                   | Unaffected unless every attempt fails                                                                               | Attempt count rises                                           |
| Postgres down during status writes                            | Status activities retry until it is back                                    | Delayed only                                                                                                        | Status lags, then catches up                                  |
| Run terminated from the Temporal UI                           | Nothing                                                                     | Reconciler: `failed`, `Processing ended unexpectedly`, within ~4 min                                                | Job and steps end as failed                                   |
| More transcodes than `TRANSCODE_CONCURRENCY`                  | They wait on the transcode queue                                            | Unaffected                                                                                                          | Steps stay `pending` until they start                         |
| Signed link expired (page open over 1 h)                      | Nothing                                                                     | —                                                                                                                   | The image or player fails; reloading the page signs new links |
| Review submitted while outputs are still being made, or twice | Nothing (the Update's validator refuses)                                    | Unchanged                                                                                                           | `409`; the page shows the current state                       |
| Temporal unreachable when a review is submitted               | Nothing; the user tries again                                               | Still `awaiting_review`                                                                                             | `503` `Could not record the review, try again`                |
| Upload events in the DLQ                                      | Redrive moves them back                                                     | Jobs created as usual                                                                                               | Set-aside events page count drops to 0                        |

## Risks / Trade-offs

- **[CPU and disk on the dev machine]** → Concurrency defaults to 2. Temp files are deleted per attempt. Uploads are capped at 500 MB already.
- **[HLS links expire after 1 hour]** → Playing a long VOD past an hour fails until reload. Accepted; CloudFront signed cookies in the deploy change remove it.
- **[Safari's native HLS cannot send the bearer header]** → hls.js is used wherever it is supported (Chromium, Firefox, and Safari 17+ via MSE). The page shows "HLS playback is not supported in this browser" otherwise.
- **[Changing the workflow breaks in-flight runs on replay]** → Dev only; see Migration Plan. Proper versioning is a deploy-stage concern.
- **[The 360p rendition for small sources is the same size as the source]** → Accepted. The spec says never upscale, and keeping one rendition keeps HLS available for every video.
- **[The reconciler describes every unfinished job every 2 minutes]** → At most 100 per run, older than 2 minutes, one Temporal call each. Fine for this app; the k6 tests will show if not.
- **[Approximate SQS counts]** → The page says "about N". The listing shows at most 10 events.

## Migration Plan

1. **Database:** a migration adds `job_steps`. Existing jobs get no rows and show "no step details" (spec).
2. **In-flight runs:** before restarting the worker with the new workflow, let running jobs finish (they take seconds), or terminate them. The reconciler then marks them failed. No workflow versioning.
3. **Infra:** `pnpm infra:deploy dev` (and `e2e`) adds the ApiRole statements and the bucket CORS rule. Then `pnpm infra:env dev` syncs `INGEST_DLQ_URL` into `apps/api/.env`.
4. **Worker settings:** `FFMPEG_PATH` (default `ffmpeg`), `TRANSCODE_CONCURRENCY` (default 2) and `RECONCILE_INTERVAL` (default `2m`) get defaults; the transcode queue name is derived (D6). The env example files document them.

**Rollback:** revert the code and drop `job_steps`. Output files stay in the bucket and are removed with the stage.
