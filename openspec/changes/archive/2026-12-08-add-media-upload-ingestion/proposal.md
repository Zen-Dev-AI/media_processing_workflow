# Proposal

## Why

The walking skeleton proved the job pipeline end to end, but jobs still process nothing: they are created by a bare `POST /jobs` with a temporary `scenario` flag and run a dummy step. The next step is real input: a user uploads a media file from the web UI, the upload itself triggers a job, and the worker reads the file's technical metadata with ffprobe. This brings in object storage, event-driven ingestion and the first real media tool, while the processing itself stays simple.

## What Changes

- **Uploads go straight to storage.** `POST /uploads` validates the file's name, type and size, reserves a job id, and returns a signed POST that lets the browser upload the file directly into an `ingest` landing bucket. Storage enforces the size and content-type limits through the signed policy.
- **Uploads create jobs through events.** When an upload finishes, the bucket sends an object-created event to an SQS queue. An ingestion consumer in the API reads the queue, records the job and starts its workflow. Events are handled at least once, so job creation is idempotent. A start that fails is retried through the queue, and the job is marked `failed` only when retries run out.
- **BREAKING:** `POST /jobs` and its temporary `scenario` field are removed. Jobs are only created from upload events.
- **The workflow does real work.** `processJob` copies the upload from the `ingest` bucket into a long-term `media` bucket, then runs ffprobe on it through a signed URL and records a summary of the media metadata (container, duration, video and audio streams) on the job. A file that is not audio or video fails the job without retrying. The dummy `simulateProcessing` step is removed.
- **Leftover uploads clean themselves up.** Files that never become a job stay in the `ingest` bucket, which expires objects after one day. Processed files live in `media`, which never expires.
- **Jobs carry their source.** Each job records the uploaded file's storage key, original filename, size and content type, plus the metadata summary once processing succeeds.
- **The jobs page gets an upload form.** A minimal form (a file input with type and size checks, upload status and errors) replaces the read-only rule. The job table also shows the filename, size and a short metadata summary.
- **Local stand-ins.** LocalStack provides S3 and SQS in `docker-compose.yml`, so `docker compose up` + `pnpm dev` still runs everything. Storage, the event source and media probing each sit behind an interface. ffprobe is installed on the developer's machine, and the worker refuses to start without it.

## Out of Scope

- AWS CDK infrastructure code. It is planned as the next change, built against the buckets and queues proven here.
- Deploying to AWS or running against real S3/SQS. The code is S3-compatible, but only LocalStack is set up and tested.
- Transcoding, thumbnails or any output files; a job only reads metadata.
- A job detail page, a workflow graph view, upload progress bars, drag-and-drop and multi-file uploads.
- Retrying, cancelling or deleting jobs from the UI.
- Running the worker in a container.
- Authentication and per-user jobs or uploads.
- Live push updates; the UI still polls.

## Capabilities

### New Capabilities

- `media-ingestion`: how media files enter the system. It covers requesting a signed upload, the limits storage enforces, how upload-finished events become jobs (idempotent, retried, failing after retries run out) and how leftover uploads expire.

### Modified Capabilities

- `jobs`: jobs are no longer created through `POST /jobs` (the `scenario` field is removed), and a failed start is retried rather than answered with a 503. Successful processing now records the source's media metadata, a new failure covers files that are not audio or video, the job list includes source and metadata fields, and the read-only jobs page becomes a page with an upload form.

## Impact

- **Infrastructure:** a `localstack` service in `docker-compose.yml`, with an init script that creates the `ingest` and `media` buckets (plus `-e2e` copies), the SQS queues and dead-letter queues, the S3-to-SQS event subscription, the lifecycle rule and CORS. It needs a free LocalStack account; `LOCALSTACK_AUTH_TOKEN` lives in the root `.env`, never committed.
- **Developer setup:** FFmpeg (for `ffprobe`) must be installed on the machine that runs the worker and the e2e tests.
- **`@repo/contracts`:** upload request and response schemas, the media metadata summary, new job fields, and a new workflow input. The `scenario` and create-job request schemas are removed.
- **`@repo/db`:** new source and metadata columns on `jobs`. The migration deletes existing placeholder jobs, which have no source.
- **`apps/api`:** a new `uploads` endpoint, a storage module, an ingestion module with the SQS consumer, and new env config for S3, SQS and upload limits. `POST /jobs` is removed.
- **`apps/worker`:** a storage module, new `promoteSource` and `probeMedia` activities, an ffprobe check at startup, and a `markSucceeded` that records metadata. `simulateProcessing` is removed.
- **`apps/web`:** an upload form and extra columns on the jobs page.
- **`apps/e2e`:** upload and ingestion tests with committed test media files. The e2e run uses its own buckets and queues.
- **Dependencies:** `@aws-sdk/client-s3`, `@aws-sdk/s3-presigned-post` and `@aws-sdk/s3-request-presigner` (api, worker), and `@aws-sdk/client-sqs` (api).
- **Docs:** `running-locally.md` (LocalStack account and token, FFmpeg install), `testing.md`, `architecture.md`.
