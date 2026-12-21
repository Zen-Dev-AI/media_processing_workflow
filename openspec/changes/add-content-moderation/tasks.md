# Tasks

Apply only after `add-captions` is archived. The order follows the vertical slice: contracts and database, worker, API, web, infra, tests, docs.

## 1. Checks before building

- [ ] 1.1 On the `dev` stage, with a scratch script under the worker role (not committed), start content moderation on a test clip's `preview.mp4` with a temporary topic and role. Confirm:
  - whether `iam:PassRole` is required for the notification role;
  - that the worker's S3 read is enough for Rekognition to read the object;
  - the SNS message shape with raw delivery.

  Record the answers in design.md D5.

- [ ] 1.2 Add `@aws-sdk/client-rekognition` to the worker at the same `3.x` line as the other AWS clients.

## 2. Contracts and database

- [ ] 2.1 `@repo/contracts/steps`: add `moderation` (after `captions`), the edges `preview → moderation` and `moderation → qc_review`, the label `Content check`, and add it to `ANALYSIS_STEPS`. Add `MODERATION_MIN_CONFIDENCE = 60`.
- [ ] 2.2 `@repo/contracts/jobs`: `ModerationResultSchema` (`flagged` and `labels[]` with `name`, `parentName`, `confidence`, `firstSeenMs`, `occurrences`), and `JobDetail.moderation` (nullable).
- [ ] 2.3 `@repo/db`: `jobs.moderation` (jsonb, nullable). Generate the migration.

## 3. Worker

- [ ] 3.1 Settings: `MODERATION_ENABLED`, `MODERATION_TOPIC_ARN` and `MODERATION_ROLE_ARN`, required only when moderation is on. Add tests.
- [ ] 3.2 A `ContentModerator` interface (start, read all pages) and `RekognitionContentModerator`. Use `ClientRequestToken` and `JobTag` from the job ID. Test with a stubbed client: pagination, and a `FAILED` status message reduced to one line.
- [ ] 3.3 `ModerationActivities`: `startModeration`, `checkModeration` and `finishModeration` (collapse to per-label entries, keep the top 20, store, mark the step). Test against PGlite with a fake moderator: collapsing, ordering, the top-20 cut, and an empty result counting as clear.
- [ ] 3.4 `AnalysisEventsConsumer`: parse Rekognition messages (raw delivery), with tests for both shapes, an unknown shape (deleted and logged), and a missing `JobTag`.
- [ ] 3.5 `processJob`: run `moderation` beside `captions` in the analysis branch, and make `qc_review` wait for both. Add workflow tests: flagged, clear, failed, disabled, audio-only, lost message.

## 4. API and web

- [ ] 4.1 `GET /jobs/:id` returns `moderation`. Update the tests.
- [ ] 4.2 Web:
  - the review panel's "Content check" block (flags, clear, not checked);
  - seek-to-timestamp on the preview player;
  - the new step in the graph;
  - component tests.

## 5. Infra

- [ ] 5.1 The topic `AmazonRekognition-<stack name>`, a raw-delivery subscription to the analysis queue, and the queue policy for the topic.
- [ ] 5.2 `RekognitionNotifyRole` with the trust conditions and `sns:Publish` on the topic. `WorkerRole` gets the Rekognition actions and `iam:PassRole` on that role only. Template tests pin all of it.
- [ ] 5.3 Outputs, `sync-env`, the e2e config (`MODERATION_ENABLED=false`) and the staging task definition.
- [ ] 5.4 `check-access`: passing a different role to `StartContentModeration` is denied.

## 6. Tests, docs and verification

- [ ] 6.1 E2E: 11 steps, `moderation` `skipped`. Review-panel tests check the "Not checked" state.
- [ ] 6.2 Docs: `dev/architecture.md` (the second event source), `dev/running-locally.md` (settings, cost), `system-design/` (moderation in the review flow), and the Temporal UI tour.
- [ ] 6.3 `pnpm turbo build`, `typecheck`, `lint`, `format:check`, `test`; deploy `dev`, then `pnpm db:migrate`; run e2e on the `e2e` stage.
- [ ] 6.4 Locally on `dev`: a clip that should be flagged and one that shouldn't. Check the review panel, the seek, the signal in the Temporal UI, and an empty dead-letter queue.
- [ ] 6.5 `openspec validate add-content-moderation --strict`.
