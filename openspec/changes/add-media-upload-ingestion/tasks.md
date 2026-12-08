# Tasks

## 1. Prerequisites, LocalStack and spike

- [x] 1.1 (Developer step) Create a free LocalStack account, put `LOCALSTACK_AUTH_TOKEN` in the root `.env` (never committed), and install FFmpeg on the machine; verify `ffprobe -version` prints a version and `.env` contains the token while `git status` does not list `.env`
- [x] 1.2 Add the `localstack` service to `docker-compose.yml` (image pinned to one version, port 4566, `SERVICES=s3,sqs`, token from `.env`) and the idempotent `ready.d` init script that creates the dev and e2e buckets, queues, DLQs, notifications, lifecycle rule and CORS from design D2; verify `docker compose up -d --wait` reports it healthy and `awslocal s3api get-bucket-notification-configuration`, `get-bucket-lifecycle-configuration` and `get-bucket-cors` on `ingest` and `ingest-e2e`, plus `awslocal sqs list-queues`, show every resource; verify a second `docker compose restart localstack` runs the script without errors
- [x] 1.3 Generate the test media in `test-fixtures/media/` (`clip.mp4` with video and audio, `tone.m4a` audio-only, `not-media.mp4` plain text) with the ffmpeg commands written in `test-fixtures/media/README.md`; verify `ffprobe` reads `clip.mp4` and `tone.m4a` with the expected streams and fails on `not-media.mp4`, and each file is under 100 KB
- [x] 1.4 Spike (throwaway script, not committed): with `@aws-sdk/client-s3`, `@aws-sdk/s3-presigned-post`, `@aws-sdk/s3-request-presigner` and `@aws-sdk/client-sqs` against LocalStack, verify (a) a signed POST with the design D5 conditions accepts `clip.mp4` and rejects a wrong `Content-Type` and a file larger than the declared size, (b) the upload produces an `ObjectCreated` message on `ingest-events` whose body matches the S3 event shape D6 expects, and (c) `ffprobe` reads a signed GET URL for the object; record the pinned LocalStack version and the results in design.md D15, and if any check fails, stop and revise the design with the user before continuing
- [x] 1.5 Add the D14 variables to `.env.example`, `apps/api/.env.example`, `apps/worker/.env.example` (and the local `.env` files) and to `turbo.json` `globalEnv`; verify the values match the compose port and the resources the init script creates
- [x] 1.6 Document LocalStack (account and token setup, resources, `awslocal` inspection commands, resetting it) and the FFmpeg install per OS in `docs/running-locally.md`; verify the documented commands run as written

## 2. Contracts (`@repo/contracts`)

- [x] 2.1 Add `packages/contracts/src/uploads.ts` (D12): `MAX_UPLOAD_BYTES`, `CreateUploadRequestSchema`, `CreateUploadResponseSchema`, `MediaMetadataSchema` and the key helpers `uploadKey`, `sourceKey`, `parseUploadKey`; export it from `index.ts` and a `./uploads` subpath; add unit tests for the request schema (accepted and rejected types, size bounds, filename length) and the key helpers (round trip, rejects non-UUID keys); verify `pnpm --filter @repo/contracts build`, typecheck and its tests pass
- [x] 2.2 Update `packages/contracts/src/jobs.ts`: remove `JobScenarioSchema` and `CreateJobRequestSchema`, change `ProcessJobInputSchema` to `{ jobId }`, and add `source` and `metadata` to `JobSchema`; verify the contracts build passes and the resulting type errors in api, worker and web are the expected ones (fixed in later groups)

## 3. Database (`@repo/db`)

- [x] 3.1 Add the D11 columns to `jobs` (`media_metadata` typed with `.$type<MediaMetadata>()`), run `pnpm db:generate`, edit the generated migration to start with `DELETE FROM jobs;`, and update `createTestDb` if needed; verify `pnpm db:migrate` applies cleanly on a database that holds walking-skeleton jobs and the PGlite helper still migrates

## 4. API: uploads, ingestion and the removed create endpoint (`apps/api`)

- [x] 4.1 Add the AWS SDK dependencies, the env schema entries, and an S3/SQS client module configured from env (endpoint, region, path style); verify the API starts against LocalStack and fails with a clear validation error when a required variable is missing
- [x] 4.2 Add `UploadStorage` with `S3UploadStorage` (D3, D5) and the `uploads` module (`POST /uploads` with `createZodDto` and `@ZodSerializerDto`); add `UploadsService` unit tests with a fake `UploadStorage` (generated job id, key, conditions, expiry, no job recorded); verify the tests pass and a `curl POST /uploads` against LocalStack returns a form that uploads `clip.mp4` successfully
- [x] 4.3 Remove `POST /jobs`, the `scenario` handling, `JobsService.create` and their tests; keep `JobWorkflowStarter` with input `{ jobId }` and treat `WorkflowExecutionAlreadyStartedError` as success; map the new source and metadata fields in `GET /jobs`; verify the api unit tests pass and `POST /jobs` returns 404
- [x] 4.4 Add the S3 event parser (Zod schema, URL-decoded keys, `s3:TestEvent`, unparseable bodies) with unit tests; verify the tests cover encoded keys with spaces and `+`, test events and garbage bodies
- [x] 4.5 Add `IngestionService.handleObjectCreated` (D7) with unit tests on PGlite and a fake starter and storage: unrecognised bucket or key ignored, missing object ignored or treated as a late duplicate, idempotent insert with decoded filename, final status skipped, start failure returns retry, last attempt marks `failed` with `Could not start processing`; verify every case passes and fails when its guard is removed
- [x] 4.6 Add `UploadEventSource` with `SqsUploadEventSource` (D6: long polling, receive count, delete on done, abortable stop) and wire it into `IngestionModule` behind `INGESTION_ENABLED`; verify with the dev stack that uploading `clip.mp4` through the 4.2 form creates a `queued` job and starts `processJob` (visible in the Temporal UI), that sending the same S3 event again to the queue does not create a second job, and that stopping the API stops polling within a few seconds
- [x] 4.7 Update `docs/architecture.md` with the ingestion flow (producer and consumer roles, buckets, queues, the new interfaces) and verify its diagrams match design D3 and D6

## 5. Worker: promote, probe and the new workflow (`apps/worker`)

- [x] 5.1 Add the AWS SDK dependencies, env entries and an S3 client module; add `MediaStorage` with `S3MediaStorage` (`promoteSource`, `createReadUrl`) and unit tests for promote idempotency (already promoted succeeds, both missing throws non-retryable `SourceMissing`); verify the tests pass
- [x] 5.2 Add `MediaProbe` with `FfprobeMediaProbe` (D9: `execFile`, protocol whitelist, timeout, Zod-parsed output, summary mapping, `UnsupportedMedia` vs retryable errors) and the startup `ffprobe -version` check; add unit tests from recorded ffprobe JSON (video+audio, audio-only, cover art, invalid) and one real-ffprobe test on `test-fixtures/media/clip.mp4` and `not-media.mp4`; verify the tests pass and the worker exits with the documented message when `FFPROBE_PATH` points to a missing binary
- [x] 5.3 Add the `promoteSource` and `probeMedia` activities, change `markSucceeded` to write the metadata in the same guarded update, and remove `simulateProcessing`; extend the activity tests on PGlite (metadata written only from `running`); verify the tests pass
- [x] 5.4 Update `processJob` to `markRunning -> promoteSource -> probeMedia -> markSucceeded` with the D8 retry policies; update the time-skipping workflow tests (success with metadata, `UnsupportedMedia` and `SourceMissing` attempted once and the job marked failed, retryable error marked failed after retries); verify the tests pass
- [x] 5.5 Verify with the dev stack (`pnpm dev`) that uploading `clip.mp4` ends `succeeded` with metadata in `GET /jobs`, the file is in `media/jobs/<id>/source` and gone from `ingest`, and uploading `not-media.mp4` as `video/mp4` ends `failed` with `Unsupported media: no audio or video stream found` without retries in the Temporal UI

## 6. Web: upload form and richer job table (`apps/web`)

- [ ] 6.1 Add `src/api/uploads.ts` (`requestUpload` parsed with `CreateUploadResponseSchema`, `uploadFile` posting `FormData` with fields first and the file last) and update `src/api/jobs.ts` for the new job shape; verify web typecheck and lint pass
- [ ] 6.2 Add `pages/jobs/components/upload-form.tsx` (D13: accept list, browser checks for type and `MAX_UPLOAD_BYTES`, uploading and started states, `role="alert"` errors, jobs query invalidated) and the new table columns (filename, `formatBytes` size, metadata summary); verify in the browser that uploading `clip.mp4` shows the progress states and the job appears and succeeds with its metadata without a reload, a PDF is rejected without any request, and the page has no retry, cancel or change controls

## 7. End-to-end tests (`apps/e2e`)

- [ ] 7.1 Pass the e2e buckets and queue (D14) to the e2e API and worker webServer entries, and remove the walking-skeleton `POST /jobs` tests; verify the todos suite still passes
- [ ] 7.2 Add API tests to `tests/jobs.spec.ts` (or a new `tests/uploads.spec.ts`): upload flow through LocalStack ends `succeeded` with metadata parsed by `JobListResponseSchema`; `POST /uploads` 400 cases; storage rejects a wrong content type and a file larger than requested and no job appears; `not-media.mp4` ends `failed` with the unsupported message; the same S3 event sent twice to `ingest-events-e2e` yields one job; verify `pnpm test:e2e` passes
- [ ] 7.3 Add browser tests: uploading `clip.mp4` through the form shows the job reaching `succeeded` with its metadata summary without a reload; `tone.m4a` succeeds with no video; a non-audio, non-video file is rejected in the browser with no job created; empty state and failed-job error still shown; verify `pnpm test:e2e` passes
- [ ] 7.4 Update `docs/testing.md` with the LocalStack and FFmpeg prerequisites, the e2e buckets and queue, the shared test media, and how tests wait for upload events; verify the documented steps run on a fresh `docker compose up -d --wait`

## 8. Verification

- [ ] 8.1 Run `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`, and verify all pass
- [ ] 8.2 Run `pnpm test:e2e` with `docker compose up -d --wait` and verify the full suite passes

## Workflow follow-up

- Archive the change once it is verified, syncing the `jobs` and `media-ingestion` specs.
- Start the next change: AWS CDK infrastructure for the buckets, queues and permissions proven here.
