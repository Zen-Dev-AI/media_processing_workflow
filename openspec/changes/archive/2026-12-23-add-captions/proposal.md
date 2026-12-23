# Proposal

## Why

Jobs produce a thumbnail, a preview and an HLS stream, but nothing a viewer can read. Captions make the outputs accessible, give the reviewer a quick way to check the audio, and are text the app could later search.

This is also the project's first step that hands work to a managed AWS service and waits for it to finish. Every step so far runs FFmpeg inside an activity and returns when it's done. Amazon Transcribe works differently: you start a job, and it reports back seconds to minutes later through an event. Building that path once, the production way (an event becomes a workflow signal, with no worker slot held while waiting), sets up the content moderation change that follows and teaches a pattern most real Temporal systems need.

## What Changes

- **A new `captions` step** runs after `preview` and before `qc_review`.
  - It sends the preview's audio to Amazon Transcribe with automatic language identification and gets WebVTT subtitles back.
  - It is skipped for sources with no audio, sources longer than 1 hour (Transcribe's limit), and stages where captions are turned off.
  - Jobs now have 10 steps.
- **Captions don't decide the job.** A failed `captions` step is recorded with its error, but the job still goes to review, and `qc_review` waits for `captions` to end. The reviewer sees that captions are missing.
- **Event-driven completion:**
  - Transcribe's EventBridge events go to a new per-stage queue, the analysis events queue.
  - The worker consumes that queue and signals the waiting workflow.
  - If an event never arrives, the workflow checks the Transcribe job itself after 10 minutes, and gives up after 1 hour.
- **Delivery:**
  - The subtitles are stored as `jobs/<id>/outputs/captions.vtt`.
  - `GET /jobs/:id` returns a short-lived link to them and the detected language.
  - The job page adds them as a captions track to both the preview and the HLS player.
- **Settings:**
  - Worker: `CAPTIONS_ENABLED`, `ANALYSIS_EVENTS_QUEUE_URL` and `ANALYSIS_JOB_PREFIX`.
  - On by default in `dev` and `staging`. Off in `e2e`, where the step is recorded as `skipped`, so the suite stays fast and free.
- **Infra (every stage):**
  - the analysis events queue, its dead-letter queue, and an EventBridge rule for this stage's Transcribe jobs;
  - Transcribe and queue permissions for `WorkerRole`.

## Capabilities

### New Capabilities

- `media-analysis`: steps that send a job's media to a managed AWS analysis service, wait for it through events, and add what it finds to the job's outputs. This change adds captions and the completion path; `add-content-moderation` adds moderation.

### Modified Capabilities

- `media-processing`: the step list and order gain `captions`, jobs have 10 step records, and `qc_review` waits for `captions` without depending on its success.
- `jobs`: `GET /jobs/:id` returns the captions link and language, and the job page shows captions in both players.
- `aws-environments`: the worker may start and read this stage's Transcribe jobs and consume the analysis events queue.

## Impact

- **Contracts:** `captions` step name and label; `captions` in the step edges; `JobOutputs.captions` (`{ url, language } | null`).
- **Database:** a `captions_language` column on `jobs` (one migration).
- **Worker:** `CaptionsActivities` (start, check, finish), a `SpeechTranscriber` interface with a Transcribe implementation, an analysis events consumer, and the `analysisJobEnded` signal and waiting logic in `processJob`.
- **API:** the captions link in `outputLinks`.
- **Web:** a captions `<track>` on the preview and HLS players, and the new step in the graph.
- **Infra:** queue, dead-letter queue, EventBridge rule, `WorkerRole` permissions, new stack outputs synced into `apps/worker/.env`.
- **E2E:** tests that count steps expect 10, with `captions` `skipped`.
- **Cost:** Transcribe bills per second of audio, about $0.024 a minute. A walkthrough clip costs cents.
- **Out of scope:**
  - translated subtitles (Amazon Translate);
  - editing captions;
  - HLS subtitle renditions in the master playlist (D6);
  - search over transcripts;
  - captions for jobs processed before this change.
