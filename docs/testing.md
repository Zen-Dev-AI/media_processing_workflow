# Testing

This monorepo combines **Vitest 4** for fast unit tests and **Playwright** for end-to-end browser and API contract tests.

## Unit Tests (`Vitest`)

- Configured in `apps/api/vitest.config.ts` and `apps/worker/vitest.config.ts` with `globals: true` and Vite 8 `resolve.tsconfigPaths: true`.
- Unit tests live alongside source files as `*.spec.ts` (excluded from production builds by each app's `tsconfig.build.json`).
- **Database tests use PGlite:** `createTestDb()` from `@repo/db/testing` runs the real migrations against an in-memory Postgres (WebAssembly), so they need no Docker. Call `reset()` between tests and `close()` at the end.
- **Review tests** (`apps/api/src/jobs/job-reviewer.temporal.spec.ts`) run the API's `JobReviewer` on the same test server, against a small stand-in for `processJob`.
- **Workflow tests** (`apps/worker/src/workflows/*.spec.ts`) run on Temporal's time-skipping test server (`TestWorkflowEnvironment.createTimeSkipping()`) with mocked activities, so retries and backoff finish instantly. The SDK downloads the test server binary on first run.
- **External services are faked at their interface** (`UploadStorage`, `OutputStorage`, `UploadEventSource`, `MediaStorage`, `MediaProbe`, `MediaTranscoder`, `SpeechTranscriber`). The S3 implementations are tested with a real `S3Client` whose `send` is stubbed, so commands are built by the SDK but never leave the process.
- **Infrastructure tests** (`infra/test/`) synthesize the CDK stack and assert on the CloudFormation template with `aws-cdk-lib/assertions` (bucket settings, the queue and its DLQ, and each role's exact policy), plus unit tests for the deploy and env-sync scripts. They need no AWS account. `pnpm infra:check-access <stage>` is the live counterpart: it assumes each app role against a deployed stage and checks what it may and may not do.
- **Auth tests in the API** build the app with `createAuthTestApp()` (`apps/api/src/auth/auth-test-app.factory.ts`): the real auth module, guard, rate limits and HTTP protections on a PGlite database, with a fixed test `JWT_SECRET` and an injectable clock, so token expiry is tested without waiting. The refresh-token store runs the library's shared store contract (`authenticationStoreContract`).
- **Web unit tests** (`apps/web/vitest.config.ts`, Node environment) cover plain modules with no DOM: the API client with the in-memory session (bearer header, one shared refresh on 401, retry, sign-out on a failed refresh; `fetch` is stubbed) and the sign-in redirect check.
- **ffprobe tests run the real ffprobe** (`apps/worker/src/probe/ffprobe-media-probe.spec.ts`), so FFmpeg must be installed (see `docs/running-locally.md`; set `FFPROBE_PATH` if it is not on `PATH`). They serve `test-fixtures/media` over a local HTTP server, as signed S3 URLs are served in production. The mapping from ffprobe JSON to `MediaMetadata` is tested separately from recorded output.

### Shared test media (`test-fixtures/media`)

Tiny generated files used by the worker's ffprobe tests and the e2e suite: `clip.mp4` (video and audio), `tone.m4a` (audio only) and `not-media.mp4` (plain text). `test-fixtures/media/README.md` lists their expected ffprobe results and the commands that regenerate them.

Run all unit tests via Turborepo:

```bash
pnpm test
```

Run in watch mode for the API:

```bash
pnpm --filter @repo/api test:watch
```

## Playwright E2E Tests (`apps/e2e`)

Playwright tests live in `apps/e2e/tests/` and are configured in `apps/e2e/playwright.config.ts`:

- **Isolated from dev:** settings live in `apps/e2e/setup/env.ts`. The suite uses its own database (`app_db_test`, override with `E2E_DATABASE_URL`; the name must end in `_test`) and starts its own servers: `@repo/api` on `http://localhost:3101`, `@repo/web` on `http://localhost:3100`, and a `@repo/worker`. It never reuses running servers, so it is safe to run while `pnpm dev` is up.
- **Temporal:** the jobs and upload tests need the Temporal dev server from `docker compose up` (`localhost:7233`). The suite's API and worker use their own task queue, `media-processing-e2e` (override with `E2E_TEMPORAL_TASK_QUEUE`), so a dev worker on `media-processing` never picks up e2e jobs, and the e2e worker never touches dev jobs. Everything else the worker names follows that queue: its transcodes run on `media-processing-e2e-transcode`, and its reconcile Schedule is `reconcile-jobs-media-processing-e2e`, which runs every 30 s (`RECONCILE_INTERVAL` in `playwright.config.ts`; no test waits on it, it only tidies up runs ended by hand while debugging). The worker has no HTTP port, so Playwright waits for its `Polling task queues` log line before starting the tests.
- **Review gates stay open:** processing stops at `awaiting_review` and the run waits for a decision with no deadline. Tests that do not approve or reject leave that run open on the local Temporal server after the database is reset. Open runs cost nothing; remove them with `docker compose exec temporal temporal workflow terminate --query 'TaskQueue="media-processing-e2e" AND ExecutionStatus="Running"' --reason cleanup --yes` if the list gets long.
- **The `e2e` AWS stage:** uploads go through real S3 and SQS in the `MediaIngestion-e2e` stack, deployed with `pnpm infra:deploy e2e`. It has its own buckets, queue and roles, and its CORS rule allows the suite's web origin (`http://localhost:3100`), so a dev API never sees e2e upload events and the e2e API never sees dev ones. The suite reads the stage's bucket names, queue URL and role ARNs from `infra/cdk-outputs.json` when `playwright.config.ts` loads; nothing about the stage goes in a `.env` file. If the outputs are missing, the run stops before starting any server, with `Deploy the e2e stage: pnpm infra:deploy e2e`.
- **Two kinds of credentials:** the test runner (global setup and the `sendUploadEvent` and `sendSetAsideEvent` helpers) uses your own SSO profile directly. The suite's API and worker get the same profile plus their role ARN, so they run as `ApiRole` and `WorkerRole` with role session names `media-e2e-api` and `media-e2e-worker`, exactly as the dev apps do. The profile is `E2E_AWS_PROFILE`, else `AWS_PROFILE`, else `default`.
- **FFmpeg:** the e2e worker runs ffprobe against signed S3 URLs and ffmpeg for the thumbnail, preview and HLS renditions, so FFmpeg must be installed (or `FFPROBE_PATH` and `FFMPEG_PATH` set).
- **Global setup (`apps/e2e/setup/global-setup.ts`):** runs before any test and
  1. checks you are signed in (STS `GetCallerIdentity`); if not, it stops with `Sign in to AWS: aws sso login`;
  2. checks the stage exists (`HeadBucket` on the landing bucket); if not, it stops with the deploy hint;
  3. creates `app_db_test` if missing and applies migrations with `runMigrations()` from `@repo/db`;
  4. deletes objects left under `uploads/` in the landing bucket by an interrupted run.

  It does **not** purge the queue: an SQS purge can take up to 60 seconds and drops events sent meanwhile. A stale event left in the queue is harmless once its upload is gone, because an event for a missing object creates no job.

- **Global teardown (`apps/e2e/setup/global-teardown.ts`):** runs after the last test. Most tests leave their job at the review gate, which has no deadline, so without it every run would leave about 25 workflow runs waiting on the local Temporal server for jobs whose database is recreated next time. It terminates every run still open on the suite's task queue (`media-processing-e2e`) and deletes the suite worker's reconcile Schedule; dev's `media-processing` runs are left alone. If Temporal can't be reached it only warns. The suite pins its API and worker to the same Temporal server (`E2E_TEMPORAL_ADDRESS`, default `localhost:7233`), whatever the apps' `.env` files say.

- **Database Fixture (`apps/e2e/fixtures/db.fixture.ts`):** Extends `@playwright/test` with `db` and `resetDb` fixtures using `createDb()` from `@repo/db`. `resetDb` truncates the app's tables (`TRUNCATE ... RESTART IDENTITY CASCADE`) for deterministic runs.
- **Auth Fixture (`apps/e2e/fixtures/auth.fixture.ts`):** every route but `/health` and the `/auth` token endpoints needs a signed-in user, so tests import `test` and `expect` from here rather than from `@playwright/test`. It adds:
  - `account`: empties the database with `resetDb`, then signs up a fresh user (`user-<uuid>@example.test`) through `POST /auth/sign-up`. The reset happens inside the fixture, before the sign-up, so tests have no `beforeEach(resetDb)`: a hook could run after the sign-up and delete the user.
  - `request`: an API request context that sends the account's access token as `Authorization: Bearer ...`.
  - `page`: a page signed in through the real sign-in page, so the browser holds the refresh cookie and a reload or `page.goto` stays signed in.

  Tests that need a signed-out browser use `context.newPage()` instead of `page`. Storage uploads (`postToStorage`) use their own request context with no bearer header: the signed form is their only credential, and S3 refuses a form post that also carries an `Authorization` header.

- **Auth settings for the suite's API** (`playwright.config.ts`): a fixed test `JWT_SECRET` (`E2E_JWT_SECRET` in `setup/env.ts`; it only signs tokens for throwaway users in the test database), and `THROTTLE_LIMIT=100000`. Every test signs up and signs in from the same IP, so the per-IP default limit (600 a minute) would be hit by a full run; it is raised for the suite only. The per-account limit (5 attempts per 15 minutes per email and IP) is left as in production, and each test uses its own email so it never shares that limit. The refresh cookie stays `Secure` (`__Secure-media-refresh`): Chromium accepts Secure cookies on `http://localhost`.
- **No development user:** the suite's API reads `apps/api/.env` and its web app runs `vite dev`, which reads `apps/web/.env.development.local`, so both would pick up a [development user](running-locally.md#development-user). `playwright.config.ts` sets `DEV_USER_EMAIL`, `DEV_USER_PASSWORD`, `VITE_DEV_USER_EMAIL` and `VITE_DEV_USER_PASSWORD` to empty strings for the servers it starts. Those win over the files, and an empty value means off. Tests therefore start from an empty sign-in form and a database without that account. The feature itself is covered by unit tests (`env.schema.spec.ts`, `dev-user.seeder.spec.ts`, `dev-user.spec.ts`) and an integration test on PGlite (`dev-user.seeder.integration.spec.ts`), not here: the suite deliberately runs without it.
- **Auth tests (`tests/auth.spec.ts`):** the API half calls the API with plain `fetch`, which keeps no cookies, so each test sends exactly the refresh cookie it means to. It covers sign-up and the cookie's attributes, a duplicate email (409), a wrong password and an unknown email failing the same way, refresh rotation and a reused token revoking the whole family, sign-out, 401 on protected routes, the sixth sign-in attempt for one email answering 429 (limits are counted per route, so a sign-up does not count toward sign-in), and a cross-origin POST answering 403. The page half covers signing up, a sign-in error, a signed-out visit to `/jobs` returning there after sign-in, staying signed in on reload, and signing out. Page tests wait for the form's test id (`sign-in-form`, `sign-up-form`) or `signed-in-email`, not for the URL: the URL changes before the new page renders.
- **Contract Assertions:** API tests parse responses with Zod schemas imported from `@repo/contracts` (`JobListResponseSchema`, `CreateUploadResponseSchema`, etc.).
- **Uploads in tests:** `apps/e2e/fixtures/uploads.ts` does what the browser does: `POST /uploads`, then a multipart post to storage with the signed fields first and the file last. Page tests pick files with `setInputFiles`, so the real form and the real storage upload run.
- **Waiting for upload events and workflows:** a job appears only after storage's event reaches the queue and the API's consumer handles it, and it finishes after the worker promotes and probes the file. On the real stage S3 delivered events in 0.3 to 1.3 seconds (median 0.8 s, measured over 20 uploads in the D12 spike of `add-aws-dev-environment`), so a job usually reaches `awaiting_review` (or `failed`) in a few seconds. API tests poll with `expect.poll`: `waitForProcessedJob` on `GET /jobs`, `waitForJobDetail` and `waitForFinalJobDetail` on `GET /jobs/:id`. Page tests rely on the page's live updates (or its polling, when a test blocks the stream) with a longer `toHaveText` timeout. Both use `FINAL_STATUS_TIMEOUT_MS` (60 s, in `fixtures/uploads.ts`), which leaves room for a cold worker, first-use role sessions, activity retries and the transcodes. Tests that need a final job approve or reject it with `approveJob` and `rejectJob`.
- **Proving that nothing happened:** for cases that must not create a job (storage rejects the upload, an event for a missing object), the test waits `NO_JOB_WAIT_MS` (5 s, in `tests/uploads.spec.ts`, about four times the slowest measured delivery) and then checks that `GET /jobs` is empty.
- **Duplicate events:** `sendUploadEvent` sends an S3 event to the e2e queue by hand, with your SSO profile, as a redelivered notification would arrive.
- **Processing tests (`tests/processing.spec.ts`):**
  - **API:** `clip.mp4` gets ten steps with the 720p and 1080p renditions skipped, and `captions` too: the suite runs with `CAPTIONS_ENABLED=false`, so it never waits for or pays for Transcribe. Its thumbnail link answers `image/jpeg` and its preview `video/mp4`. Its master playlist lists only `360p/index.m3u8`, and every segment link in the rendition playlist answers 200. It ends `succeeded` once approved. `tone.m4a` gets an `audio/mp4` preview with thumbnail and HLS skipped, and its master playlist answers 404. `not-media.mp4` fails at `probe` (`probe: Unsupported media: ...`) with every later step skipped. Unknown jobs answer 404, and calls without a token 401.
  - **Review:** a rejection without a note gets 400; with a note the job is `rejected` and keeps its outputs; a different second decision gets 409. A decision on a `running` job gets 409: that job is inserted straight into the database, so the test cannot race the worker to `awaiting_review`.
  - **Page:** the graph draws all ten steps and follows the job to `succeeded` without a reload. The thumbnail loads, and the preview and the HLS stream play (`currentTime` advances, muted). An unknown job shows "Job not found", and a signed-out visit returns to the job page after sign-in. The review panel approves; it refuses a rejection with an empty note without sending anything, then rejects with a note.
- **Signed links carry no bearer header:** S3 rejects a request that has both a signature in the URL and an `Authorization` header. Tests fetch thumbnails, previews and segments with a plain request context, and the web app's HLS player adds the token only to requests for the API's own URL (the playlists), never to the S3 segments.
- **Set-aside event tests (`tests/set-aside-events.spec.ts`):** `sendSetAsideEvent` puts an S3 event straight on the e2e dead-letter queue with your SSO profile, so a test gets a set-aside event without ten failed deliveries. There are two tests, an API one and a page one, because every SQS move takes 15 to 30 s:
  - **API:** a listing shows the event's upload key and leaves it set aside; a move answers 202 and an immediate second one 409; once the job's own upload event is moved back, there is still only one job.
  - **Page:** "No upload events are set aside" with no action, then the listed event, then "Move back for handling" until none are set aside.

  SQS makes these tests slow and fiddly, and they wait for it rather than read once:
  - **Counts trail:** new messages show up in the count a few seconds late, so the tests poll the listing (up to 90 s).
  - **A move can miss a new event:** SQS decides what a move covers from its own count when the move starts. A move started seconds after an event arrived can complete with 0 moved. `moveAllBack` then moves again, as a user would; the page offers the action again a minute after the start.
  - **Status lags too:** right after a move starts, SQS can still report the previous, finished move. `moveAllBack` waits to see the new move running before it waits for it to end, so that move cannot carry off the next test's event.
  - **Clean start:** before each test, `moveAllBack` empties anything an earlier run left (each such event is handled and dropped, as its upload does not exist).
  - **Run time:** the two tests take about 2 to 4 minutes of the suite's total.

- **Live update tests (`tests/live-updates.spec.ts`):**
  - **API:** `GET /job-events` answers 401 without a token. With one, an upload sends `job-changed` events naming its job, with `"job"` in their parts (the job row) and with `"steps"` (its steps). The stream never ends, so the test reads it with Node's `fetch` and aborts it, not with Playwright's request client, which waits for the whole body.
  - **Job page:** follows a job to `awaiting_review`, then stays quiet for 7 s, with no requests for the job where polling would make three. An approval made through the API then shows as `succeeded`.
  - **Fallback:** `page.route('**/job-events', (route) => route.abort())` blocks the stream, and the same job page still reaches `awaiting_review` and `succeeded`, now by polling (at least two requests in the 7 s).
  - The suite's database gets the `notify_job_changed` triggers from the migrations like any other schema change; the worker needs nothing new.
  - Batching (250 ms windows) and the jobs list ignoring steps-only changes are covered by unit tests (`job-event-streams.spec.ts`, `job-invalidator.spec.ts`), not here: timing a window or counting list refetches in a browser would be flaky.

### Running E2E Tests Locally

1. Make sure FFmpeg is installed (`ffprobe -version` works) and you are signed in to AWS (`aws sts get-caller-identity` works; if not, run `aws sso login`). If your profile is not the default one, set `AWS_PROFILE` (or `E2E_AWS_PROFILE`) in the shell.
2. Deploy the `e2e` stage (first time, or after it was destroyed; see `docs/running-locally.md` for account setup):
   ```bash
   pnpm infra:deploy e2e
   ```
3. Start PostgreSQL and Temporal and wait until they are healthy (the suite creates and migrates its own database):
   ```bash
   docker compose up -d --wait
   ```
4. Install Chromium (first time only):
   ```bash
   pnpm --filter @repo/e2e exec playwright install chromium
   ```
5. Build shared packages and run Playwright:
   ```bash
   pnpm build
   pnpm test:e2e
   ```
6. To debug interactively with Playwright UI:
   ```bash
   pnpm --filter @repo/e2e test:e2e:ui
   ```

When you are done for a while, tear the stage down with `pnpm infra:destroy e2e`; it costs almost nothing while idle, but nothing in it needs to persist.
