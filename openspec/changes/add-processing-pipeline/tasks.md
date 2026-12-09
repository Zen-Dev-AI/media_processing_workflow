# Tasks

The order follows the vertical slice (contracts, db, then infra, worker, api, web, e2e), after a spike. Infra comes before the worker and the API because both need the new permissions to run against the dev stage. Both stages were destroyed after the previous change: `pnpm infra:deploy dev` is needed for the spike and from group 4 on, and `pnpm infra:deploy e2e` before group 8. FFmpeg (`ffmpeg` and `ffprobe`) must be on `PATH` or set with `FFMPEG_PATH` and `FFPROBE_PATH`.

## 1. Spike and dependencies

- [x] 1.1 Run the D12 spike (throwaway code, not committed) against the deployed dev stage and record the results in design.md D12:
  - (1) produce a 360p HLS rendition of `test-fixtures/media/clip.mp4` with ffmpeg, upload it under a `jobs/<uuid>/outputs/hls/` key, add a temporary CORS rule for `http://localhost:3000`, and play a rewritten playlist with signed segment links in Chromium with hls.js, the playlist served by a local endpoint that requires a bearer header;
  - (2) render a custom React Flow 13 node in the web app (package name, CSS import, node API);
  - (3) find the minimal ApiRole permissions for `StartMessageMoveTask` and `ListMessageMoveTasks` on the DLQ and how long moving 2 messages takes;
  - (4) create or update a Temporal Schedule at startup with SDK 1.27, and read a failed run's message;
  - (5) capture ffmpeg 9.1's `-progress pipe:1` output;
  - (6) a Workflow Update with a validator: refused, accepted, and sent after the run completed (D13).

  If (1) fails, stop and revisit D7 with the user.

- [x] 1.2 Add the dependencies, pinned to exact versions:
  - `@xyflow/react` and `hls.js` to `apps/web`;
  - `@aws-sdk/lib-storage` to `apps/worker`.

  Verify `pnpm install` succeeds and `pnpm turbo build` passes.

## 2. Contracts

- [x] 2.1 Add the Zod-free `packages/contracts/src/steps.ts` (D1): `STEP_NAMES`, `STEP_EDGES`, `HLS_RENDITIONS` (name, height, video bitrate), step labels, and the `./steps` export. Verify unit tests check that:
  - every edge names known steps;
  - the graph has no cycles;
  - edges only go forward in `STEP_NAMES` order;
  - the module imports nothing from `zod`.
- [x] 2.2 Add to `jobs.ts` and `uploads.ts`:
  - `awaiting_review` and `rejected` in `JOB_STATUSES`, `ReviewSchema` on `JobSchema`, and `ReviewRequestSchema` (`approve`, or `reject` with a 1–1000 character note) (D8, D13);
  - `StepStatusSchema`, `StepSchema`, `JobDetailSchema` and `JobDetailResponseSchema` (D8);
  - the output key helpers under `jobs/<id>/outputs/` (D2);
  - the set-aside event schemas (count, events with upload key or null, first-received time, receive count, move status) (D11).

  Verify `pnpm --filter @repo/contracts test` covers:
  - each key helper;
  - a valid and an invalid job detail (progress outside 0–100, unknown step name);
  - review requests: approve without a note, reject with a note, and reject without a note refused.

## 3. Database

- [x] 3.1 Add the `job_steps` table (D2) and the review columns on `jobs` (`review_decision`, `review_note`, `reviewed_at`, `reviewed_by` with `ON DELETE SET NULL`) to `packages/db` with `ON DELETE CASCADE` to `jobs` and primary key `(job_id, name)`, and generate a migration with `pnpm db:generate`. Add `job_steps` to the truncate lists in `@repo/db/testing` and `apps/e2e/fixtures/db.fixture.ts`. Verify:
  - the generated SQL creates only that table and adds only the review columns;
  - `pnpm db:migrate` applies it to the dev database;
  - the db, api and worker unit tests (PGlite) pass.

## 4. Infrastructure

- [x] 4.1 In `infra`, add:
  - the ApiRole statements `ReadJobOutputs` (`s3:GetObject` on `jobs/*/outputs/*` in the media bucket), `InspectAndRedriveSetAsideEvents` and `ReturnSetAsideEvents`, with the minimal SQS actions found in 1.1 (D7, D11);
  - the media bucket CORS rule (`GET`, `HEAD` from the stage's web origin, allowed header `Range`).

  Verify the assertion tests in `infra/test/` check each statement's exact actions and resources, that the source key pattern is not readable by the API, and the CORS rule per stage.

- [x] 4.2 Extend `pnpm infra:check-access`:
  - the API may get an output key and is denied the source key and `PutObject` in the media bucket;
  - the API may start a move from the DLQ.

  Make `pnpm infra:env` write `INGEST_DLQ_URL` to `apps/api/.env`, and update `apps/api/.env.example`. Verify the script tests pass, then deploy with `pnpm infra:deploy dev`, run `pnpm infra:env dev` and `pnpm infra:check-access dev`, and confirm every check passes.

## 5. Worker

- [x] 5.1 Update the status activities and add `StepRecorder` (D3):
  - `markRunning` inserts the 9 pending steps in the same transaction;
  - add `markAwaitingReview` (job `running → awaiting_review`, `qc_review` running) and `markReviewed` (job `awaiting_review → succeeded | rejected` with the review columns; `qc_review` succeeded, or failed with `Rejected: <note>`) (D13);
  - `markSucceeded` is removed: approval makes a job `succeeded` through `markReviewed`, and `probeMedia` stores the metadata;
  - add `markStepFailed` and `markStepsSkipped`;
  - every step and job write is guarded (final statuses never change);
  - the status activities retry without `scheduleToCloseTimeout` (D10).

  Verify unit tests on PGlite cover:
  - pending rows created once (repeat-safe);
  - attempt and error recorded per attempt, and the error kept on the next attempt;
  - `succeeded` clears the error;
  - no write changes a final step or a step of a final job.

- [x] 5.2 Add `MEDIA_TRANSCODER`/`MediaTranscoder` and `FfmpegMediaTranscoder` (D5): thumbnail, preview (video and audio-only) and HLS rendition commands, `-progress` parsing into a percentage, `Transcoding failed` and `Could not create the thumbnail` messages, and the non-retryable error for a missing binary; add `FFMPEG_PATH` to the worker env schema and `.env.example`. Verify the tests run the real ffmpeg on `test-fixtures/media` served over local HTTP, and check with ffprobe that:
  - `clip.mp4` gives a 320x240 JPEG thumbnail;
  - its preview is H.264/AAC 320x240 MP4;
  - `tone.m4a` gives an AAC-only MP4;
  - a 360p rendition of `clip.mp4` stays 240 high, with a VOD playlist and segments;
  - progress reaches 100;
  - a missing binary gives the non-retryable error.

  Unit-test the progress parser on recorded output.

- [x] 5.3 Add to `MediaStorage`:
  - `putOutputFile(key, path, contentType)` with `@aws-sdk/lib-storage` `Upload`;
  - `putOutputText(key, body, contentType)` for the master playlist;
  - an HLS directory upload that stores the segments before the playlist.

  Verify `s3-media-storage.spec.ts` with a stubbed `S3Client.send` checks:
  - keys under `outputs/` and content types;
  - that the playlist goes last.

- [x] 5.4 Add the output activities `createThumbnail`, `createPreview`, `createHlsRendition` and `writeHlsPlaylist` (D5). Each runs inside `StepRecorder.run`. Transcode activities heartbeat and write progress at most every 2 s. Each attempt's temp directory is removed in `finally`. `writeHlsPlaylist` builds the master playlist from the succeeded renditions (`BANDWIDTH`, `RESOLUTION`). Also, `probeMedia` stores the metadata on the job. Verify unit tests with a fake transcoder, a fake storage and a mocked activity context cover:
  - recorded progress and heartbeats;
  - temp-dir cleanup on success and failure;
  - the master playlist text for 360p+720p;
  - metadata stored by `probeMedia`.
- [x] 5.5 Rewrite `processJob` as the D4 graph, with `planOutputs` in `workflows/plan.ts` and `allSettled` for the output steps; the transcode activities go on the derived transcode queue with the D6 timeouts. Verify `planOutputs` unit tests cover 320x240, 1280x720, 1920x1080 and audio-only. Verify the time-skipping workflow tests (mocked activities) cover:
  - video success (steps and statuses as in specs/media-processing);
  - audio-only;
  - `thumbnail` failing while the others succeed (job failed with `thumbnail: ...`, run failed with the same message);
  - `probe` failing (outputs skipped);
  - no rendition succeeding (`hls_playlist` skipped);
  - the QC gate (D13): the run waits at `awaiting_review`; an approve Update completes it with `{ status: 'succeeded' }`; a reject Update with a note completes it with `{ status: 'rejected' }`; the validator refuses an Update before outputs are ready, a second Update, and a rejection without a note (`NotAwaitingReview`, `NoteRequired`);
  - a failed output step skipping `qc_review`.
- [x] 5.6 Add the second worker for the transcode queue (D6), on the queue `transcodeTaskQueue(TEMPORAL_TASK_QUEUE)`, with `TRANSCODE_CONCURRENCY` (default 2) in the env schema and `.env.example`. Verify:
  - env-schema tests cover the defaults;
  - with `pnpm dev` and the dev stage, uploading `clip.mp4` through the web app ends `succeeded` with every expected step and output in the media bucket (`aws s3 ls` under `jobs/<id>/outputs/`);
  - the Temporal UI shows the transcode activities on the transcode queue.
- [x] 5.7 Add the reconciler (D10):
  - the `reconcileJobs` workflow;
  - the `findUnfinishedJobs` and `reconcileJob` activities, using a Temporal `Client` in the worker;
  - the `reconcile-jobs` Schedule, created or updated at worker startup, with interval `RECONCILE_INTERVAL` (default `2m`).

  Verify the activity tests run on the time-skipping test environment and PGlite, and cover:
  - a terminated run giving `failed` with `Processing ended unexpectedly`, running steps failed and pending steps skipped;
  - a completed run giving `succeeded`, or `rejected` with the note, from the run's result;
  - a job `awaiting_review` with its run still running left unchanged;
  - a failed run giving its message;
  - a running run and a missing run leaving the job unchanged.

  Then, against dev, terminate a running job's run in the Temporal UI and confirm the job ends `failed` within one interval.

- [x] 5.8 Update `docs/architecture.md` (the step graph, the two task queues, step records, the reconciler) and `docs/running-locally.md` (FFmpeg now required for the worker, the new worker settings, where outputs land in the bucket, the Schedule in the Temporal UI). Verify every command and path in the changed sections works as written.

## 6. API

- [x] 6.1 Add `OUTPUT_STORAGE`/`OutputStorage` and `S3OutputStorage` (`signReadUrl`, `readText`) (D7). Verify unit tests with a stubbed `S3Client.send` check:
  - signed GET links for output keys with a 1-hour expiry;
  - reading text.
- [x] 6.2 Add `GET /jobs/:id` (D8). It returns `JobDetailResponse`, with steps in `STEP_NAMES` order and outputs only for succeeded steps. The preview content type comes from the metadata. An unknown or non-UUID id gets 404. Verify the jobs service and controller tests cover every scenario in specs/jobs "Get a job" (including `steps: []` for a job without step rows) and the 401 without a token.
- [x] 6.3 Add the HLS routes `GET /jobs/:id/hls/master.m3u8` and `GET /jobs/:id/hls/:rendition/index.m3u8` (D7). The rendition playlist has each segment line rewritten to a signed link. Both send `application/vnd.apple.mpegurl` and `Cache-Control: no-store`, and give 404 unless `hls_playlist` succeeded and the rendition succeeded. Verify unit tests cover:
  - master passthrough;
  - segment rewriting (comments and tags untouched);
  - 404 for an audio-only job and an unknown rendition;
  - 401 without a token.
- [x] 6.4 Add `SET_ASIDE_EVENT_QUEUE`/`SetAsideEventQueue` and `SqsSetAsideEventQueue` (D11), the `INGEST_DLQ_URL` env setting, and the routes `GET /ingestion/set-aside-events` and `POST /ingestion/set-aside-events/redrive` (202, or 409 while a move runs). Verify:
  - unit tests with a stubbed `SQSClient` cover peeking without deleting (`VisibilityTimeout=0`, de-duplication by message id), unreadable bodies giving a null key, the 409, and the move status;
  - the controller tests cover 401.
- [x] 6.5 Update `docs/architecture.md` (the new routes, signed links and HLS playlist rewriting, the set-aside events flow) and `docs/running-locally.md` (`INGEST_DLQ_URL`; curl/PowerShell examples for `GET /jobs/:id`, the master playlist and the set-aside events). Verify the examples run as written against `pnpm dev` and the dev stage.

- [x] 6.6 Add `POST /jobs/:id/review` (D13): validate the body with `ReviewRequestSchema`, call the run's `submitReview` Update with the signed-in user's id through the Temporal client, and map `NotAwaitingReview` and `WorkflowNotFoundError` to 409, `NoteRequired` to 400, an unknown job to 404, and an unreachable Temporal to 503 `Could not record the review, try again`; answer 200 with the job. Verify unit tests with a fake Update starter cover every scenario in specs/jobs "Review a job" and the 503.

## 7. Web

- [x] 7.1 Add the API calls and query options in `src/api/jobs.ts` and `src/api/ingestion.ts`:
  - `getJob` parsed with `JobDetailResponseSchema`, polling every 2 s until final, with 404 mapped to "not found";
  - the set-aside event list and redrive.

  Verify unit tests cover the poll interval function (polls while `queued` or `running`, stops when final) and response parsing.

- [x] 7.2 Add the job page `pages/_signed-in/jobs/$jobId/` (D9):
  - a React Flow graph with fixed positions from a layout constant;
  - a custom step node (label, status badge, attempt above 1, progress bar, error);
  - dragging and connecting off;
  - job summary and metadata;
  - "Job not found" and "No step details" states;
  - test ids for the graph, each step node and its status.

  Verify a unit test checks the layout constant has a position for every step and that the nodes and edges are built from `STEP_NAMES` and `STEP_EDGES`. With `pnpm dev`, check that a running job's nodes change status without a reload.

- [x] 7.3 Add the output viewers: the thumbnail image, a `<video>` or `<audio>` preview by content type, and an HLS player component with hls.js. It adds the bearer header only for URLs on the API, refreshes the session before loading, and shows a message where hls.js is unsupported. Verify:
  - a unit test of the header rule: API URL gets the header, S3 URL does not;
  - in the browser against dev, the preview and the HLS stream of `clip.mp4` play, and the network panel shows no `Authorization` header on S3 requests.
- [x] 7.4 Link each job's filename in the jobs table to its job page (the only link in the row). Add the set-aside events page `pages/_signed-in/set-aside-events/`:
  - the count ("about N") and the listed events;
  - one "Move back for handling" action that is hidden when nothing is set aside;
  - the move status, polled every 5 s while running;
  - a header link to the page.

  Verify in the browser against dev that the link opens the job page and that the set-aside events page shows the empty state.

- [x] 7.5 Update `docs/running-locally.md` (the browser walkthrough: open a job, watch the graph, play the outputs, the set-aside events page) and `AGENTS.md` if the web layout rules need the new page folders. Verify the walkthrough steps match the app.

- [x] 7.6 Add the review panel to the job page (D9, D13): while the job is `awaiting_review`, the stream (or the audio preview), the metadata, Approve, and Reject with a required note (the form refuses an empty note); after a decision, the decision, note and time; status badges for `awaiting_review` and `rejected` on both pages. Verify a unit test of the form's note rule, and in the browser against dev that approving and rejecting a job each end it as specified and the panel then shows the decision.

## 8. End-to-end tests

- [x] 8.1 Update `apps/e2e`:
  - jobs now stop at `awaiting_review`: add `approveJob` and `rejectJob` helpers, and make the existing tests that expect `succeeded` approve the job first (or expect `awaiting_review`);
  - pass `FFMPEG_PATH` and `RECONCILE_INTERVAL` to the worker (the transcode queue follows `TEMPORAL_TASK_QUEUE`), and `INGEST_DLQ_URL` (from the e2e stage outputs) to the API, in `playwright.config.ts`;
  - change "jobs have no controls" to allow exactly one link per row, to the job page;
  - add `getJob` and a `waitForFinalJobDetail` helper.

  Verify `pnpm test:e2e` passes against the deployed e2e stage.

- [x] 8.2 Add `tests/processing.spec.ts`. API cases:
  - review: reject without a note gets 400; reject with a note gives `rejected` with the note and outputs still available; a second decision gets 409; a decision on a `running` job gets 409; 401 without a token;
  - `clip.mp4` reaches `awaiting_review` and, once approved, `succeeded`: 9 steps with `hls_720p` and `hls_1080p` skipped; the thumbnail link returns a JPEG; the preview link returns `video/mp4`; the master playlist lists only 360p; the rendition playlist's segment links each return 200;
  - `tone.m4a` succeeds with thumbnail and HLS skipped and an `audio/mp4` preview; its master playlist gets 404;
  - `not-media.mp4` fails at `probe` with outputs skipped;
  - `GET /jobs/:id` gives 404 for an unknown id and 401 without a token.

  Page cases:
  - the graph shows every step and reaches succeeded without a reload;
  - the thumbnail is shown;
  - the preview and the HLS player start playing (`currentTime` advances);
  - an unknown job shows "Job not found";
  - a signed-out visit returns to the job page after sign-in;
  - the review panel: watch the stream, approve, and see `succeeded` with the approval; on another job, reject with a note and see `rejected`; Reject with an empty note is refused.

  Verify the tests pass.

- [x] 8.3 Add `tests/set-aside-events.spec.ts`, with a helper that sends an S3 event straight to the e2e DLQ (SSO profile, like `sendUploadEvent`). Cover:
  - listing shows the event's upload key and leaves the count unchanged;
  - redrive moves it back, and an event for an upload whose job exists creates no second job;
  - a second redrive while one runs gets 409 (if the move finishes too fast to observe, cover 409 in unit tests only and note it in docs/testing.md);
  - the page flow from listed events to "none set aside".

  Verify the tests pass.

- [ ] 8.4 Update `docs/testing.md`:
  - FFmpeg for the e2e worker;
  - the transcode queue and reconcile interval used by the suite;
  - what the processing and set-aside event tests cover;
  - the DLQ helper;
  - why HLS segment requests carry no bearer header.

  Verify the documented steps run as written.

## 9. Verification

- [ ] 9.1 Run `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`; verify all pass.
- [ ] 9.2 With `docker compose up -d --wait` and the `e2e` stage deployed, run `pnpm test:e2e` twice in a row; verify both runs pass. Then decide with the user whether to destroy the `dev` and `e2e` stages.

## Workflow follow-up

- Archive the change once verified, which syncs its deltas into `openspec/specs/`.
- Then propose `add-live-job-updates` (server-sent events replacing polling on the jobs and job pages).
