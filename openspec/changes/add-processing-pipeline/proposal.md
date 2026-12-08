# Proposal

## Why

A job today only moves its upload into long-term storage and reads its metadata, so there is nothing to watch and nothing to play. The project's goal is a media pipeline whose workflow, step progress and errors are visible in the UI. This change adds real processing steps that produce files, records each step so the UI can draw the workflow as a graph, and gives every job its own page.

It also closes two known gaps from earlier changes: a job can stay `running` forever if its run ends while a status write keeps failing, and upload events moved to the dead-letter queue can only be seen in the AWS console.

## What Changes

- **Processing steps.** After `promote` and `probe`, a job runs output steps in parallel, each an FFmpeg activity writing to the job's folder in the long-term bucket:
  - `thumbnail`: a JPEG frame from the video. Skipped for audio-only files.
  - `preview`: a small browser-playable file: 720p (never upscaled) H.264/AAC MP4, or AAC audio for audio-only files.
  - `hls_360p`, `hls_720p`, `hls_1080p`: HLS streaming renditions. A rendition taller than the source is skipped, except the smallest, which always runs. Then `hls_playlist` writes the master playlist that lists the renditions produced. HLS is skipped for audio-only files.
- **Step records.** Every job gets one record per step: status (`pending`, `running`, `succeeded`, `failed`, `skipped`), attempt number, progress for long steps, start and end times, and the last error. The fixed step graph (which step follows which) is defined once in `@repo/contracts`, so the API and the UI draw the same shape.
- **Job outcome.** Output steps run to the end even if one of them fails. If any failed, the job `fails` with the first failed step's error, keeping the outputs the other steps produced. Metadata is stored as soon as `probe` finishes, so a failed job can still show it.
- **QC review gate.** When every output is ready, a last step, `qc_review`, pauses the workflow, as a broadcast QC check would. The job is `awaiting_review` until a person watches the stream on the job page and approves it (the job `succeeds`) or rejects it with a note (the job ends `rejected`, outputs kept). The decision reaches the waiting workflow as a Temporal Workflow Update through `POST /jobs/:id/review`. There is no deadline.
- **Job API.** `GET /jobs/:id` returns the job with its steps and outputs. Thumbnail and preview come as short-lived signed links. HLS playlists are served by the API (`GET /jobs/:id/hls/...`), which rewrites each segment into a signed link, because a signed link to a playlist cannot carry signatures for the files it references.
- **Job page.** `/jobs/$jobId` draws the step graph with React Flow (`@xyflow/react`): each step's status, attempt, progress and error. It also shows the thumbnail, the preview in a video or audio player, and the HLS stream in a player (`hls.js`). The page polls until the job is final. Rows on the jobs page link to it. **BREAKING** for the current spec only: the jobs page now has links (it still has no controls to retry, cancel or change jobs).
- **Stuck jobs are reconciled.** A scheduled check (a Temporal Schedule) finds jobs still `queued`, `running` or `awaiting_review` whose workflow run has ended. It sets them to the run's outcome, so no job stays unfinished after its run is gone. Status writes inside the workflow keep retrying until they succeed instead of giving up after five minutes.
- **Set-aside upload events.** A page lists the events in the stage's dead-letter queue (the upload key and why it is there, as far as the event shows) and can move them all back to the upload event queue, where they are handled as usual.
- **Infrastructure.**
  - The API may read only job output files (not sources) in the long-term bucket, to sign links.
  - The API may inspect and redrive the dead-letter queue.
  - The long-term bucket allows browser `GET` requests from the stage's web app, which HLS playback needs.
  - The worker's transcode steps run on their own task queue with a concurrency limit, so a few large files cannot starve status writes and probes.

## Capabilities

### New Capabilities

- `media-processing`: the processing steps a job runs (including the `qc_review` gate), what each one produces and when it is skipped, the step records, how step failures decide the job's outcome, and how outputs are delivered for viewing and playback.

### Modified Capabilities

- `jobs`:
  - successful and failed processing now depend on the output steps;
  - metadata is kept on failed jobs that got past `probe`;
  - adds `GET /jobs/:id`, the job page with its graph and players, and reconciling jobs whose run ended;
  - the jobs page links each row to its job page.
  - adds the `awaiting_review` and `rejected` statuses, the review decision on each job, and `POST /jobs/:id/review`.
- `media-ingestion`: set-aside upload events can be listed and moved back for handling.
- `aws-environments`:
  - the API may read job outputs in the long-term bucket, and inspect and redrive the dead-letter queue;
  - the long-term bucket accepts browser reads only from the stage's web app.

## Out of Scope

- Live push updates (server-sent events). The UI keeps polling; the next change, `add-live-job-updates`, replaces it.
- Retrying, cancelling or deleting jobs or single steps from the UI, and reprocessing a rejected job.
- Review deadlines, assigning reviewers, several reviewers per job, and annotations on the timeline; a review is one decision with one note.
- Per-user job ownership, and any authorization beyond being signed in. The app has a single user.
- Choosing steps or encoding settings per upload; the pipeline and its settings are fixed.
- Audio-only HLS, captions, DRM, CDN delivery (CloudFront) and signed cookies.
- Running the worker in a container or deploying it; FFmpeg stays a local install, as ffprobe is today.
- Inspecting or redriving single dead-letter messages; the redrive moves all of them.
- Backfilling steps or outputs for jobs processed before this change; their job page says no step details exist.

## Impact

- **Contracts (`packages/contracts`):** the step names, the graph, step statuses, step and output schemas, `JobDetailResponse`, the dead-letter schemas, and output key helpers.
- **Database (`packages/db`):** a new `job_steps` table and a migration.
- **Worker (`apps/worker`):**
  - the workflow becomes the step graph;
  - new FFmpeg activities with heartbeats and progress;
  - step-record activities;
  - a second task queue for transcodes;
  - a reconcile workflow and its schedule;
  - a Temporal client for describing runs;
  - output uploads to S3;
  - new settings: `FFMPEG_PATH`, `TRANSCODE_TASK_QUEUE`, `TRANSCODE_CONCURRENCY`.
- **API (`apps/api`):**
  - `GET /jobs/:id` and the HLS playlist routes;
  - signing output links;
  - dead-letter routes using SQS `StartMessageMoveTask`;
  - a new `INGEST_DLQ_URL` setting.
- **Web (`apps/web`):**
  - the job page with React Flow, a video/audio player and hls.js;
  - links from the jobs table;
  - a set-aside events page.
  - New dependencies: `@xyflow/react`, `hls.js`.
- **Infra (`infra`):**
  - the ApiRole statements (read outputs only, dead-letter redrive);
  - the long-term bucket CORS rule;
  - the env sync for `INGEST_DLQ_URL`.
- **Tests and docs:**
  - unit tests per layer;
  - e2e tests for the steps, the job page and playback, and the dead-letter redrive;
  - `docs/architecture.md`, `docs/running-locally.md` and `docs/testing.md`.
