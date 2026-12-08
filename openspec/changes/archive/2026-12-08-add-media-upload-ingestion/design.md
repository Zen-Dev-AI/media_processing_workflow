# Design

## Context

See proposal.md for why and what, `specs/media-ingestion/spec.md` and `specs/jobs/spec.md` for the required behavior.

Current state, from the archived walking skeleton (`openspec/changes/archive/2026-12-08-add-jobs-walking-skeleton/design.md`):

- `apps/api` creates jobs through `POST /jobs`, starts `processJob` through `JobWorkflowStarter` (5 s start deadline), and answers 503 when the start fails.
- `apps/worker` runs `processJob`: `markRunning -> simulateProcessing -> markSucceeded`, with `markFailed` in a catch. Status writes are guarded conditional UPDATEs, so repeats and late writes are harmless (archived D4).
- Workflow ID = job ID with conflict policy `FAIL` and reuse policy `REJECT_DUPLICATE` (archived D5).
- `docker-compose.yml` runs Postgres and the Temporal dev server. The API, worker and web app run on the host through `pnpm dev`.
- e2e starts its own API, web app and worker against `app_db_test` and the `media-processing-e2e` task queue.
- ffprobe is not installed on the development machine yet.

```
  browser                                 apps/api (Nest)
  -------                                 ---------------
  1. POST /uploads {filename,type,size} -->  UploadsService
                                               reserve jobId, sign POST policy
     <-- {jobId, upload:{url,fields}, expiresAt}
  2. POST multipart form ------------------> LocalStack S3  bucket "ingest"
                                               key uploads/<jobId>
                                               |  s3:ObjectCreated:*
                                               v
                                            LocalStack SQS  "ingest-events"  (DLQ after 10)
                                               |  long poll
                                               v
                                          apps/api IngestionModule
                                               SqsUploadEventSource -> IngestionService
                                               - ignore keys that are not uploads/<uuid>
                                               - HEAD object (size, type, original filename)
                                               - INSERT job ... ON CONFLICT DO NOTHING
                                               - start processJob (already started = ok)
                                               - delete message; on failure leave it for retry
                                               |
                                               v  Temporal task queue
                                          apps/worker  processJob({jobId})
                                               markRunning
                                               promoteSource   ingest/uploads/<jobId>
                                                               -> media/jobs/<jobId>/source
                                               probeMedia      ffprobe <signed GET URL>
                                               markSucceeded(metadata)
                                               catch -> markFailed(safe message)

  3. GET /jobs (polling, 2 s) <-- Postgres <-- guarded status writes
```

## Goals / Non-Goals

**Goals:**

- Uploads never pass through the API process, and storage itself enforces size and type limits.
- Job creation is driven only by storage events, and is safe under at-least-once delivery.
- The same S3 and SQS code runs against LocalStack and real AWS; only configuration differs.
- Every new external dependency (storage, upload events, media probing) sits behind an interface that unit tests can fake.

**Non-Goals:**

- Consuming or alerting on the dead-letter queue (messages there are inspected by hand).
- Multipart uploads for files above 5 GB, resumable uploads, or upload progress reporting.
- Checking that LocalStack actually runs lifecycle expiry (see Risks).
- Removing the duplicated `DatabaseModule` between the API and the worker.

## Decisions

### D1. LocalStack provides S3 and SQS locally

A `localstack` service in `docker-compose.yml` (image `localstack/localstack:2026.11.2`, the version proven in the spike), port 4566, `SERVICES=s3,sqs,sts`, with `LOCALSTACK_AUTH_TOKEN` read from the root `.env`. Since March 2026 the LocalStack image requires a (free) account token.

- `sts` is required even though the apps never call it: LocalStack uses it internally to deliver S3 event notifications. Without it, uploads succeed but no event reaches SQS (found in the spike).
- State is not persisted. Buckets and queues are recreated by the init script on every start, and uploaded files are lost on restart. Jobs whose source files are gone after a restart keep their recorded metadata. Persistence is not worth the setup for local use.

- **Alternatives:**
  - (a) MinIO: the community edition no longer publishes images and its repository was archived in February 2026 with unpatched CVEs.
  - (b) Garage, SeaweedFS or RustFS: their support for S3 event notifications was not verified, and each would need a spike.
  - (c) Real S3 and SQS during development: breaks "`docker compose up` + `pnpm dev` runs everything", and needs an AWS account to run the app or its tests.
  - (d) A webhook from the storage server to the API: a second event path that differs from AWS (S3 to SQS), and the API must be reachable from inside Docker.
- **Why:** the local event path is the AWS path. S3 sends `ObjectCreated` to SQS, and the API polls SQS, so one event-source implementation serves both. LocalStack can also host the CDK stack in the next change (`cdklocal`).

### D2. An init script creates every bucket and queue; the apps never create infrastructure

A shell script, `docker/localstack/ready.d/01-media-ingestion.sh`, is mounted at `/etc/localstack/init/ready.d/` and runs once LocalStack is ready. It is idempotent, so it can run on every start. It calls the plain `aws` CLI with `--endpoint-url`, because `awslocal` is deprecated and prints a large warning on every call. JSON attribute values are built with `python3`, since the image has no `jq`. The compose health check reads `/_localstack/init/ready` with Python (the image has no `curl`), and reports healthy only once every init script has succeeded. For each environment (`dev`, `e2e`) it creates:

| Resource          | dev                         | e2e                                 | Settings                                                                                       |
| ----------------- | --------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------- |
| Landing bucket    | `ingest`                    | `ingest-e2e`                        | lifecycle: expire all objects after 1 day; CORS: `POST` from `http://localhost:3000` / `:3100` |
| Long-term bucket  | `media`                     | `media-e2e`                         | no expiry, no CORS                                                                             |
| Event queue       | `ingest-events`             | `ingest-events-e2e`                 | visibility timeout 30 s; redrive to the DLQ after 10 receives                                  |
| Dead-letter queue | `ingest-events-dlq`         | `ingest-events-e2e-dlq`             | retention 14 days                                                                              |
| Notification      | `ingest` -> `ingest-events` | `ingest-e2e` -> `ingest-events-e2e` | `s3:ObjectCreated:*`, prefix `uploads/`                                                        |

The queue policy that lets S3 send messages is written the same way as on AWS, even though LocalStack does not enforce it, so the CDK change can copy it.

- **Alternative:** the API or worker creates missing buckets and queues on startup. **Rejected:** app code would own infrastructure, the next change hands that to CDK, and the apps would need broader permissions than they should have in AWS.

### D3. Storage, events and probing sit behind interfaces; S3 and SQS have one implementation each

| Interface           | App    | Methods                                                                        | Implementation (local and AWS) |
| ------------------- | ------ | ------------------------------------------------------------------------------ | ------------------------------ |
| `UploadStorage`     | api    | `createUploadPost(jobId, filename, contentType, sizeBytes)`, `headUpload(key)` | `S3UploadStorage`              |
| `UploadEventSource` | api    | `start(handler)`, `stop()`                                                     | `SqsUploadEventSource`         |
| `MediaStorage`      | worker | `promoteSource(jobId)`, `createReadUrl(key)`                                   | `S3MediaStorage`               |
| `MediaProbe`        | worker | `probe(url)`                                                                   | `FfprobeMediaProbe`            |

Each app gets only what it needs: the API never reads or moves media, and the worker never signs uploads. Nest DI binds each interface to a token (the same pattern as `DRIZZLE_DB`). Unit tests bind fakes.

**Local stand-in vs AWS implementation.** The project rule asks for a local stand-in and an AWS implementation per external service. For S3 and SQS, the stand-in is at the infrastructure level: LocalStack _is_ the stand-in, and the AWS SDK code is the AWS implementation. Config selects the target:

- `AWS_ENDPOINT_URL=http://localhost:4566` plus `S3_FORCE_PATH_STYLE=true` locally.
- Both unset on AWS.
- Credentials: `AWS_ACCESS_KEY_ID=test` / `AWS_SECRET_ACCESS_KEY=test` locally (LocalStack accepts any values, so these are not secrets), and the task role on AWS. The apps declare both keys as optional env variables and pass them to the clients explicitly when set. Nest's `ConfigModule` only exposes variables the Zod schema validates, so the SDK's default provider chain would not find them in `process.env` (found while building task 4.2). With the keys unset, the default provider chain applies.

A second, filesystem-based implementation was rejected. It could not sign POST policies or emit events, so it would test none of what matters here. `FfprobeMediaProbe` is also the AWS implementation, since the worker's future container image ships FFmpeg.

### D4. Bucket layout and object keys

- Landing: `ingest` bucket, key `uploads/<jobId>`.
- Long-term: `media` bucket, key `jobs/<jobId>/source`. Later outputs go under `jobs/<jobId>/...`.
- Keys never contain the user's filename, so filenames need no escaping in keys and cannot collide. The original filename travels as object metadata `x-amz-meta-original-filename`, URL-encoded because S3 metadata must be ASCII.
- Key helpers (`uploadKey(jobId)`, `sourceKey(jobId)`, `parseUploadKey(key)`) live in `@repo/contracts`, so the API and worker agree on the layout.
- **Alternative:** one bucket with tag-based expiry (tag uploads "pending" and remove the tag when the job is created). **Rejected:** a missed tag removal deletes a real source file. It would also depend on tag-filtered lifecycle rules behaving the same in LocalStack and AWS, and it mixes leftovers with long-term files.

### D5. Uploads use a signed POST policy, capped at the requested size

`POST /uploads` validates the request with `CreateUploadRequestSchema`:

- `filename`: 1 to 255 characters.
- `contentType`: matches `^(audio|video)/[a-z0-9.+-]+$`.
- `sizeBytes`: integer, from 1 to `MAX_UPLOAD_BYTES`. That is 500 MiB, a constant in `@repo/contracts` that the web form also checks.

The API then generates a job id (`randomUUID`) and calls `createPresignedPost` (`@aws-sdk/s3-presigned-post`) with:

- `Key: uploads/<jobId>`
- `Fields`: `Content-Type` and `x-amz-meta-original-filename`
- `Conditions`: `["content-length-range", 1, sizeBytes]`, `["eq", "$Content-Type", contentType]` and `["eq", "$x-amz-meta-original-filename", encodedName]`
- `Expires`: 15 minutes

The response is `{ jobId, upload: { url, fields }, expiresAt }`. The browser posts `fields` first and the file last, as S3 requires.

- Capping at the _requested_ size rather than at `MAX_UPLOAD_BYTES` is stricter: a client cannot declare 1 KB and send 500 MB. It also lets e2e test the rejection with tiny files.
- **Alternative:** a signed PUT. **Rejected:** a signed PUT URL cannot limit the upload size.
- Nothing is recorded at this point. A reserved id that is never used leaves no trace (see D7).

### D6. `SqsUploadEventSource` long-polls the queue inside the API

- `IngestionModule` starts the poller on `onApplicationBootstrap` and stops it on `onApplicationShutdown` with an `AbortController`.
- Each poll uses `ReceiveMessage` with `WaitTimeSeconds=20`, `MaxNumberOfMessages=10` and `MessageSystemAttributeNames=[ApproximateReceiveCount]`.
- Messages are handled one at a time. Throughput is not a concern locally, and this keeps the start logic easy to follow.
- The body is parsed with a Zod schema for the S3 event format (`Records[].eventName`, `s3.bucket.name`, `s3.object.key`, `s3.object.size`). Object keys arrive URL-encoded with `+` for spaces and are decoded.
- `s3:TestEvent` messages (sent when the notification is configured) and unparseable bodies are logged and deleted.
- The handler returns `"done"` (delete the message) or `"retry"` (leave it: it becomes visible again after the 30 s visibility timeout).
- `INGESTION_ENABLED` (default `true`) lets the API run without polling, for example in API unit tests.
- **Shutdown order:** Nest calls every `onModuleDestroy` hook before any `onApplicationShutdown` hook, and orders hooks of the same kind by module depth.
  - The consumer stops in `onModuleDestroy`. It aborts the long poll and finishes the message in progress.
  - The Postgres, Temporal and AWS connections close in `onApplicationShutdown`, so a message being handled never loses its connections.
  - The API's `DatabaseModule` and `TemporalModule` moved from `onModuleDestroy` to `onApplicationShutdown` for this.
  - A graceful shutdown during a long poll takes a few milliseconds (verified in task 4.6).

**Why in the API:** job creation stays in one place next to `JobsService`, and the worker stays a pure Temporal worker. S3 is the producer, the API consumes upload events and produces workflow starts, and the worker consumes workflow tasks. See the explore discussion summarized in proposal.md.

- **Alternatives:**
  - (a) Consume in the worker: the worker would need a Temporal client and its own copy of job creation, which breaks the "worker = Temporal worker" rule in `docs/architecture.md`.
  - (b) A separate `apps/ingestor`: the cleanest separation, but a fourth app to configure and start in e2e. It is a cheap refactor later, because the consumer sits behind `UploadEventSource`.
  - (c) A long-running Temporal workflow that polls SQS: SQS I/O belongs in activities, and a polling workflow would only re-create SQS long polling inside Temporal.

### D7. Job creation is idempotent and the start is retried through the queue

`IngestionService.handleObjectCreated(record, receiveCount)`:

1. Ignore and delete when the bucket is not the configured landing bucket, or the key is not `uploads/<uuid>` (spec: unrecognised objects).
2. `headUpload(key)`. A missing object means the upload expired or was already promoted:
   - If a job with that id exists, the event is a late duplicate: delete it.
   - Otherwise, log it, ignore it and delete it.
3. Insert the job with `ON CONFLICT (id) DO NOTHING`, using:
   - `status = queued`
   - `source_key = jobs/<id>/source`
   - `source_filename` (decoded from metadata), `source_size_bytes` (from `ContentLength`) and `source_content_type` (from `ContentType`)
4. If the job's status is already final, delete the message. This covers a duplicate event after the job failed because retries ran out.
5. Start `processJob({ jobId })` through the existing `JobWorkflowStarter`. `WorkflowExecutionAlreadyStartedError` counts as success, because the duplicate start was rejected by the workflow ID policy (spec: one job per upload, one run per job).
6. On success, delete the message.
7. On a start failure:
   - If `receiveCount < INGESTION_MAX_START_ATTEMPTS` (default 5): return `"retry"`.
   - Otherwise: run the guarded update `queued -> failed` with `Could not start processing` and delete the message.

The DLQ (10 receives) only catches messages whose handling _crashes_ before step 7. An example is Postgres being down, where the job cannot even be marked failed.

- **Alternatives for retry timing:** call `ChangeMessageVisibility` with exponential backoff instead of the fixed 30 s. **Deferred:** the fixed timeout gives about 2.5 minutes of retries, which covers a Temporal restart locally, with less code.
- The `JobsService.create` path and its 503 response are removed, together with `POST /jobs`.

### D8. `processJob` becomes promote, then probe

```
processJob({ jobId }):
  try:
    markRunning(jobId)
    promoteSource(jobId)
    metadata = probeMedia(jobId)
    markSucceeded(jobId, metadata)
  catch err:
    markFailed(jobId, failureMessage(err))
    rethrow
```

| Activity                                       | startToClose | Retries                            | Non-retryable types |
| ---------------------------------------------- | ------------ | ---------------------------------- | ------------------- |
| `markRunning` / `markSucceeded` / `markFailed` | 10 s         | unchanged (scheduleToClose 5 min)  | none                |
| `promoteSource`                                | 2 min        | 5 attempts, 1 s initial, backoff 2 | `SourceMissing`     |
| `probeMedia`                                   | 2 min        | 5 attempts, 1 s initial, backoff 2 | `UnsupportedMedia`  |

**`promoteSource`:**

- `CopyObject` from `ingest/uploads/<id>` to `media/jobs/<id>/source`, then `DeleteObject` from `ingest`. A single copy handles up to 5 GB, well above the 500 MiB limit.
- It is idempotent on retry: if the upload is missing but the source exists, the promote already happened, so it succeeds.
- If both are missing, it throws non-retryable `SourceMissing` ("Uploaded file is no longer available").

**How errors become non-retryable:** `MediaStorage` and `MediaProbe` throw plain domain errors (`SourceMissingError`, `UnsupportedMediaError`), and `MediaActivities` converts them to `ApplicationFailure.create({ type, nonRetryable: true })`. The retry policy itself lists no non-retryable types. Found while building task 5.4: the SDK types a plain `Error` by `error.constructor.name` (`SourceMissingError`), not `error.name`, so listing `SourceMissing` in `nonRetryableErrorTypes` did not match.

**`probeMedia`:**

- Gets a 5-minute signed GET URL for the source and calls `MediaProbe.probe(url)`.
- The metadata summary (under 1 KB) is returned as the activity result and passed to `markSucceeded`, which writes it in the same guarded update as the status. The guard is `WHERE status = 'running'`.

`simulateProcessing` and the `scenario` input are deleted. The workflow input becomes `{ jobId }`, and the keys are derived through the D4 helpers. Deriving keys from the ID only keeps workflow history small and keeps the key layout in one place.

### D9. `FfprobeMediaProbe` runs ffprobe on a signed URL

**The call:**

```
execFile(FFPROBE_PATH, ['-v','error','-protocol_whitelist','http,https,tcp,tls',
                        '-print_format','json','-show_format','-show_streams', url],
         { timeout: 60_000, maxBuffer: 10 MiB })
```

- `execFile` without a shell, so the URL is never interpreted by a shell.
- `-protocol_whitelist` stops a crafted file (for example a playlist) from making ffprobe open local files or other protocols.
- ffprobe reads only what it needs through HTTP range requests, so there is no download and no temp file.

**The result:**

- The JSON output is parsed with a Zod schema of the ffprobe fields we use, then mapped to `MediaMetadata` (in `@repo/contracts`):

```
{ container: { formatName, durationSeconds, bitRate },
  video: { codec, width, height, frameRate } | null,
  audio: { codec, channels, sampleRate } | null }
```

- Only the first video stream and the first audio stream are summarized. Cover-art streams (`disposition.attached_pic = 1`) don't count as video.
- `frameRate` comes from `avg_frame_rate` ("30000/1001"), rounded to 3 decimals.
- Missing durations or bit rates become `null`.

**Errors:**

- A non-zero exit whose stderr shows the input could not be parsed ("Invalid data found when processing input"), or output with neither stream, becomes non-retryable `UnsupportedMedia` with the spec's message.
- Spawn failures, timeouts and HTTP errors stay retryable.

**Startup check:** `onApplicationBootstrap` runs `ffprobe -version` and throws `ffprobe not found at "<path>": install FFmpeg or set FFPROBE_PATH`, so a missing install fails at startup rather than on the first job.

- **Alternatives:**
  - (a) npm packages that ship an ffprobe binary (`@ffprobe-installer/ffprobe`, `ffprobe-static`): old ffprobe builds, a binary downloaded at install time, and little maintenance.
  - (b) The worker in a container with FFmpeg: hurts the dev loop, and breaks signed URLs, since a URL signed for `localhost:4566` cannot be reached from a container, and re-signing for another host invalidates it.
  - (c) Downloading to a temp file first: unnecessary, since ffprobe reads only headers through range requests.
- **Why:** installing FFmpeg on the developer's machine is one documented step, and the worker image in a later deploy change adds it anyway.

### D10. Failure modes and how errors reach the UI

| Failure                                                | Retried?                                     | Job outcome                     | Message on the page                                        |
| ------------------------------------------------------ | -------------------------------------------- | ------------------------------- | ---------------------------------------------------------- |
| Upload request invalid                                 | no                                           | no job                          | form shows the 400 validation message                      |
| Storage rejects the upload (type, size, expired)       | no                                           | no job                          | form shows "Upload failed"                                 |
| Temporal unreachable when the event arrives            | yes, through SQS (5 receives, about 2.5 min) | `failed` if it never recovers   | `Could not start processing`                               |
| Postgres unreachable when the event arrives            | yes, through SQS; then DLQ                   | no job (event in DLQ)           | none; the job never appears (see Risks)                    |
| Upload expired or promoted before the event is handled | no                                           | no job / existing job unchanged | none                                                       |
| Source missing during promote                          | no (`SourceMissing`)                         | `failed`                        | `Uploaded file is no longer available`                     |
| Storage or ffprobe I/O error                           | yes (5 attempts)                             | `failed` after retries          | first line of the error, made safe by `toSafeErrorMessage` |
| File is not audio or video                             | no (`UnsupportedMedia`)                      | `failed`                        | `Unsupported media: no audio or video stream found`        |

The existing `failureMessage` / `toSafeErrorMessage` path (archived D9) carries every workflow error to `jobs.error_message`, and the page already shows it.

### D11. Data model

`jobs` gains:

| Column                | Type              | Notes                                             |
| --------------------- | ----------------- | ------------------------------------------------- |
| `source_key`          | `text not null`   | `jobs/<id>/source` in the `media` bucket          |
| `source_filename`     | `text not null`   | original filename, decoded                        |
| `source_size_bytes`   | `bigint not null` | Drizzle `mode: 'number'` (500 MiB fits safely)    |
| `source_content_type` | `text not null`   |                                                   |
| `media_metadata`      | `jsonb null`      | `.$type<MediaMetadata>()`; set by `markSucceeded` |

- The generated migration is edited to start with `DELETE FROM jobs;`. Walking-skeleton rows have no source and cannot satisfy `NOT NULL`. They are local placeholder data only.
- `JobSchema` gains `source: { filename, sizeBytes, contentType }` and `metadata: MediaMetadata | null`. `source_key` is internal and not exposed.
- **Alternatives:**
  - (a) Typed columns for each metadata field: about 10 mostly-null columns and a migration per new field.
  - (b) A `media_assets` table now: a join and a 1:N model for something that is 1:1 today. Outputs get their own table when transcoding arrives.
  - (c) Storing ffprobe's raw JSON: large, and it can be re-created by probing again.

### D12. Contracts

`@repo/contracts/jobs` loses `JobScenarioSchema` and `CreateJobRequestSchema`. `ProcessJobInputSchema` becomes `{ jobId }`.

A new `@repo/contracts/uploads` (exported from `index.ts` and as a subpath) contains:

- `MAX_UPLOAD_BYTES`
- `CreateUploadRequestSchema` and `CreateUploadResponseSchema` (`upload.fields: z.record(z.string(), z.string())`)
- `MediaMetadataSchema`
- the key helpers from D4

### D13. Web: upload form on the jobs page

- `src/api/uploads.ts`:
  - `requestUpload` calls `POST /uploads` through the shared ky client and parses the response with `CreateUploadResponseSchema`.
  - `uploadFile` posts a `FormData` (fields first, file last) to the returned URL with plain `fetch`. The URL is absolute and must not get the API prefix or JSON headers.
- `pages/jobs/components/upload-form.tsx`:
  - a file input with `accept="audio/*,video/*"`
  - a check in the browser of `file.type` and `MAX_UPLOAD_BYTES` before any request
  - a `useMutation` with states idle, uploading and started ("Uploaded clip.mp4, processing will start shortly")
  - errors shown in a `role="alert"` element
  - on success, the form resets and invalidates the jobs query
- The job table adds filename (truncated, full name in `title`), size (`formatBytes`) and a metadata summary such as `1:05 · 1920x1080 · h264 / aac`.
- **Alternative:** TanStack Form for the upload. **Not needed:** there is one field and no client-side form state beyond the file. A plain controlled input with `useMutation` is simpler. The todos page remains the TanStack Form reference.

### D14. Configuration and e2e isolation

| Variable                                      | api     | worker | Default / dev value                                | e2e value               |
| --------------------------------------------- | ------- | ------ | -------------------------------------------------- | ----------------------- |
| `AWS_ENDPOINT_URL`                            | x       | x      | `http://localhost:4566`                            | same                    |
| `AWS_REGION`                                  | x       | x      | `us-east-1`                                        | same                    |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | x       | x      | `test` / `test`                                    | same                    |
| `S3_FORCE_PATH_STYLE`                         | x       | x      | `true`                                             | same                    |
| `INGEST_BUCKET`                               | x       | x      | `ingest`                                           | `ingest-e2e`            |
| `MEDIA_BUCKET`                                |         | x      | `media`                                            | `media-e2e`             |
| `INGEST_QUEUE_URL`                            | x       |        | `http://localhost:4566/000000000000/ingest-events` | `.../ingest-events-e2e` |
| `INGESTION_ENABLED`                           | x       |        | `true`                                             | `true`                  |
| `INGESTION_MAX_START_ATTEMPTS`                | x       |        | `5`                                                | `5`                     |
| `FFPROBE_PATH`                                |         | x      | `ffprobe`                                          | `ffprobe`               |
| `LOCALSTACK_AUTH_TOKEN`                       | compose |        | none (in root `.env`, never committed)             |                         |

- The e2e webServer entries pass the e2e values, in the same way the e2e Temporal task queue is passed today. The new variables are added to `turbo.json` `globalEnv`.
- **CORS:** the landing buckets allow `POST` from `http://localhost:3000` and `http://localhost:3100`. No other origins are needed, since only the browser posts to storage.

### D15. Testing

**Unit (Vitest):**

- api:
  - `UploadsService` with a fake `UploadStorage`
  - the S3 event parser: encoded keys, test events, garbage
  - `IngestionService` on PGlite with a fake starter: ignore, idempotent insert, final status skip, retry, failure on the last attempt
- worker:
  - `promoteSource` idempotency with a fake S3 client wrapper
  - `FfprobeMediaProbe` mapping from recorded ffprobe JSON fixtures (video+audio, audio-only, cover art, invalid)
  - one real-ffprobe test on the committed clip. ffprobe is a stated prerequisite, so this test fails rather than skips when it is missing.
  - workflow tests on the time-skipping server: success, unsupported media not retried, `SourceMissing`, failure marks failed

**e2e (Playwright):**

- API: the upload flow through LocalStack ends `succeeded` with metadata.
- Upload request validation (400s).
- Storage rejects a wrong content type and a file larger than requested.
- A non-media file ends `failed` with the unsupported message.
- A duplicate S3 event sent straight to the e2e queue still yields one job.
- Browser: an upload through the form appears and succeeds; a non-media type is rejected in the browser; metadata is shown.

**Test media:** committed under a root `test-fixtures/media/` folder, shared by the worker's real-ffprobe test and e2e:

- `clip.mp4`: 1 s, 320x240 test pattern plus a 440 Hz tone, H.264/AAC, a few tens of KB.
- `tone.m4a`: 1 s AAC.
- `not-media.mp4`: plain text.

The ffmpeg commands that generated them are documented next to them.

**Spike first (task 1):** before building on them, confirm in LocalStack that:

- POST policy conditions are enforced (wrong type and oversize are rejected),
- `ObjectCreated` events reach SQS with the expected body,
- ffprobe can read a signed GET URL from LocalStack.

Record the LocalStack version used and the results here, as with archived D7.

**Spike result (2026-12-08): all checks pass with `localstack/localstack:2026.11.2`, `@aws-sdk/*` 3.1186.0 and ffprobe 9.1.**

| Check                                          | Result                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid signed POST (D5 conditions)              | `204`; the object is stored at `uploads/<jobId>`                                                                                                                                                        |
| `Content-Type` field different from the policy | `403 AccessDenied`                                                                                                                                                                                      |
| File larger than the declared size             | `400 EntityTooLarge`                                                                                                                                                                                    |
| Permission used after it expired               | `403 AccessDenied`                                                                                                                                                                                      |
| `key` field changed to another id              | `403 AccessDenied`                                                                                                                                                                                      |
| Event on SQS                                   | one message per accepted upload, none for rejected ones; `eventName` is `ObjectCreated:Post`; `s3.bucket.name`, `s3.object.key` and `s3.object.size` as expected; `ApproximateReceiveCount` is returned |
| `s3:TestEvent`                                 | sent to the queue when the notification is configured, so the consumer must ignore it (as D6 plans)                                                                                                     |
| HEAD                                           | returns `ContentLength`, `ContentType` and `Metadata["original-filename"]` (URL-encoded as sent, e.g. `my%20clip%20%C3%BC.mp4`)                                                                         |
| ffprobe on a signed GET URL                    | reads both streams through `http://localhost:4566/...` with `-protocol_whitelist http,https,tcp,tls`                                                                                                    |

Findings that changed the setup:

- `SERVICES` must include `sts` (see D1).
- Queue URLs returned by LocalStack use the host `sqs.us-east-1.localhost.localstack.cloud:4566`. The `http://localhost:4566/000000000000/<queue>` form in D14 also works and avoids depending on that DNS name.

## Risks / Trade-offs

- **[LocalStack needs an account, and its licensing has changed before]** -> The token is per developer and stays out of git. The image is pinned. All code targets plain S3/SQS APIs, so replacing LocalStack touches only compose and the init script.
- **[LocalStack fidelity: policy enforcement or events may differ from AWS]** -> The spike checks the three behaviors this design depends on before anything is built on them. Real-AWS behavior is checked in a later deploy change.
- **[Lifecycle expiry is not run by LocalStack, so leftover uploads stay locally]** -> The rule is still configured and checked by reading it back. Leftovers in a local bucket are harmless, and `docker compose down -v` clears them.
- **[Postgres down while events arrive: messages end in the DLQ and the job never appears]** -> Accepted for now. The DLQ keeps messages for 14 days for inspection, and a redrive or DLQ consumer is future work.
- **[An event is lost or never delivered, so a finished upload has no job]** -> SQS keeps messages until they are deleted, and the landing file expires after a day. The user sees no job and can upload again. No reconciliation job in this change.
- **[ffprobe versions differ between machines]** -> Only stable fields of `-show_format -show_streams` JSON are used and validated with Zod. Unknown fields are ignored.
- **[A long-poll loop in the API ties ingestion throughput to the API process]** -> Fine for local use. `UploadEventSource` allows moving the consumer to its own app later.
- **[Removing `POST /jobs` breaks the walking-skeleton e2e tests and curl workflows]** -> Those tests are replaced in this change, and the docs are updated.

## Migration Plan

1. Create a free LocalStack account and put `LOCALSTACK_AUTH_TOKEN` in the root `.env`.
2. Install FFmpeg (`winget install Gyan.FFmpeg`, `brew install ffmpeg` or `apt install ffmpeg`).
3. `docker compose up -d --wait`, then `pnpm db:migrate`. The migration deletes existing placeholder jobs.
4. Copy the new variables from each app's `.env.example`.

**Rollback:** revert the change and run the previous migration's schema (drop the new columns). Uploaded objects live only in LocalStack volumes.
