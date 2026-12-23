# Tasks

The order follows the vertical slice: contracts and database, worker, API, web, infra, tests, docs.

## 1. Checks before building

- [x] 1.1 Against the `dev` stage, with a scratch script under the worker role (not committed), start a Transcribe job on a test clip's `preview.mp4` with `IdentifyLanguage` and VTT subtitles, writing to `jobs/<id>/analysis/transcribe/`. Confirm:
  - whether the caller's permissions are enough without `DataAccessRoleArn`;
  - the `Subtitles.SubtitleFileUris` value;
  - the EventBridge event's exact shape.

  Record the answers in design.md, and switch to the data access role in D7 if needed.

- [x] 1.2 Add `@aws-sdk/client-transcribe` to the worker at the same `3.x` line as `@aws-sdk/client-s3`.

## 2. Contracts and database

- [x] 2.1 `@repo/contracts/steps`: add `captions` to `STEP_NAMES` (before `qc_review`), the edges `preview → captions` and `captions → qc_review`, the label `Captions`, and an `ANALYSIS_STEPS` list. Update the specs that pin the step list.
- [x] 2.2 `@repo/contracts/uploads`: `captionsKey(jobId)` (`outputs/captions.vtt`) and `transcribeOutputPrefix(jobId)` (`jobs/<id>/analysis/transcribe/`), with tests.
- [x] 2.3 `@repo/contracts/jobs`: `JobOutputs.captions` (`{ url, language } | null`).
- [x] 2.4 `@repo/db`: `jobs.captions_language` (varchar 35, nullable). Generate the migration, and check the notify trigger still fires as before.

## 3. Worker

- [x] 3.1 Settings: `CAPTIONS_ENABLED`, `ANALYSIS_EVENTS_QUEUE_URL` and `ANALYSIS_JOB_PREFIX`, with the latter two required only when captions are on. Add tests.
- [x] 3.2 A `SpeechTranscriber` interface (start, describe, delete) and `TranscribeSpeechTranscriber`, with stubbed SDK client tests: conflict on start means already started, and failure reasons are reduced to one line.
- [x] 3.3 `CaptionsActivities`: `startCaptions`, `checkCaptions` and `finishCaptions` (copy the VTT, store the language, delete the Transcribe job), with step-status writes. Test them against PGlite and a fake transcriber and storage.
- [x] 3.4 `workflows/analysis.ts`: the `analysisJobEnded` signal and an `awaitAnalysisJob(providerJobId, check)` helper (10-minute checks, 1-hour limit, first result per provider job wins).
- [x] 3.5 `processJob`:
  - run `captions` after `preview` in its own branch;
  - record a failure without failing the job;
  - make `qc_review` wait for it.

  Add workflow tests with the time-skipping environment: an event, a lost event, a failed job, a duplicate event, disabled captions, a source with no audio, a source over an hour long, a failed preview.

- [x] 3.6 `analysis-events/`: an SQS consumer that parses Transcribe events, maps names to job IDs, signals, and deletes or keeps messages as in D2. Stop it in `onModuleDestroy`. Unit tests with a stubbed SQS client and Temporal client.
- [x] 3.7 Register the activities on the main task queue.

## 4. API and web

- [x] 4.1 `JobsService.outputLinks`: a captions link and language when `captions` succeeded. Update the tests for `GET /jobs/:id`.
- [x] 4.2 Web: add a captions `<track>` (with `crossOrigin`) to the preview and HLS players, show the new step in the graph, and add unit tests for its label and link (`lib/captions.spec.ts`; the web app has no component test setup, so the players were checked in the browser in 6.4).

## 5. Infra

- [x] 5.1 An `AnalysisEvents` construct: the queue, the dead-letter queue, the EventBridge rule (filtered by the stack-name prefix) and a queue policy limited to the rule's ARN. Output the queue URL and the prefix.
- [x] 5.2 `WorkerRole`: the Transcribe actions on this stage's job-name prefix, and receive and delete on the analysis queue. Add template tests that pin both, including that another stage's prefix isn't covered.
- [x] 5.3 `sync-env` writes the new worker settings. The e2e Playwright config sets `CAPTIONS_ENABLED=false`. The staging task definition passes them.
- [x] 5.4 `check-access`: add a Transcribe read of another stage's job name, expected to be denied.

## 6. Tests, docs and verification

- [x] 6.1 E2E: update the step-count and step-graph expectations (10 steps, `captions` `skipped`).
- [x] 6.2 Docs: `dev/architecture.md` (the analysis events path), `dev/running-locally.md` (settings, cost, turning captions off), `system-design/` (the step graph and the async-service pattern), and the Temporal UI tour (the signal in a job's history).
- [x] 6.3 `pnpm turbo build`, `typecheck`, `lint`, `format:check`, `test`; deploy `dev`, then `pnpm db:migrate`; run e2e on the `e2e` stage.
- [x] 6.4 Locally on `dev`: upload a clip with speech and confirm captions in both players, the `analysisJobEnded` signal in the Temporal UI, and an empty dead-letter queue. Then stop the worker mid-wait, start it again, and confirm the job still finishes.
- [x] 6.5 `openspec validate add-captions --strict`.
