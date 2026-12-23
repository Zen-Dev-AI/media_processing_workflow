# Design

## Context

- **Today's steps** are all FFmpeg runs inside activities. `processJob` runs `promote` and `probe`, then the output steps side by side (`runOutputSteps`), then waits at the review gate (the `submitReview` update). A failed output step fails the job and skips `qc_review`.
- **Steps and edges** live in `@repo/contracts/steps` (`STEP_NAMES`, `STEP_EDGES`, `STEP_LABELS`), which the workflow, the API and the step graph share.
- **Outputs** live under `jobs/<id>/outputs/` in the media bucket. The API hands out signed links in `JobsService.outputLinks`.
- **The preview** is `preview.mp4`: H.264/AAC for video sources, AAC-only for audio sources.
- **Ingestion** already consumes an SQS queue in the API (`SqsUploadEventSource`, `IngestionConsumer`), with a dead-letter queue and long polling. The new consumer copies that shape.
- **Stages:** `dev`, `e2e` and `staging` share one AWS account and region. `dev` and `staging` even share the task queue name `media-processing`, on different Temporal servers. Anything account-wide, like Transcribe job names and EventBridge, must carry the stage.

Facts from AWS's docs (checked 2026-12-21):

- Transcribe emits `source: aws.transcribe`, `detail-type: Transcribe Job State Change`, with `detail.TranscriptionJobName` and `detail.TranscriptionJobStatus` (`COMPLETED` or `FAILED`, plus `FailureReason` on failure).
  - Events are best-effort.
  - `StartTranscriptionJob` takes `IdentifyLanguage`, `Subtitles.Formats: ['vtt']`, `OutputBucketName` and `OutputKey`. Subtitle files go to the same place as the transcript.
  - Media formats include `mp4` and `m4a`. Audio longer than 1 hour fails with `audioTooLong`.

## Goals / Non-Goals

**Goals:**

- Captions for every job with audio, shown in both players.
- One reusable path for analysis services that report back asynchronously: start the job, wait for an event as a signal, fall back to checking, then finish.
- Captions never block review, and are off in e2e.

**Non-Goals:**

- Translation, caption editing, transcript search.
- HLS subtitle renditions (D6).
- Backfilling older jobs.

## Decisions

### D1. A `captions` step after `preview`, transcribing the preview

- **Placement:**
  - `STEP_NAMES` gains `captions` between `hls_playlist` and `qc_review`.
  - Edges: `preview → captions` and `captions → qc_review`.
  - A second `patched('captions')` guard keeps runs that began before this step (such as jobs waiting for review) replaying.
  - In the workflow, `captions` starts as soon as `preview` succeeds, alongside the HLS steps that are still running.
- **Input:** Transcribe reads `preview.mp4`, not the source.
  - The preview is always a format Transcribe accepts (MP4 with AAC).
  - It's small: one encode, at most a few hundred MB, in the same bucket.
  - The source can be any container FFmpeg reads (MKV, AVI), which Transcribe may refuse.
- **Skipped** when:
  - the preview failed (nothing to read);
  - `metadata.audio` is null;
  - the duration is over 3600 s;
  - captions are off for the stage. The workflow can't read settings, so the start activity returns `{ disabled: true }` and the workflow records `skipped`.
- **Alternative: transcribe the source.** Rejected: the format risk above, for no benefit.

### D2. Completion arrives as an event and becomes a signal

```text
worker activity ──StartTranscriptionJob──► Transcribe
                                              │ job state change (best-effort)
                                              ▼
                          EventBridge rule (this stage's name prefix)
                                              ▼
                          analysis events queue (SQS, + DLQ)
                                              ▼
                 worker: AnalysisEventsConsumer ──signal analysisJobEnded──► processJob
```

- **Starting:**
  - `startCaptions(jobId)` starts the Transcribe job and returns its name. It is named `<ANALYSIS_JOB_PREFIX>-captions-<jobId>`, and the prefix is the stack name, for example `MediaIngestion-dev`.
  - The workflow then waits in `condition()`. No activity is running, so no worker slot is held.
- **Routing:** each stage's EventBridge rule matches `detail.TranscriptionJobName` with `prefix: "<stack name>-"`, so a stage only ever receives its own events (spec "Event from another stage").
- **The consumer** lives in the worker as `analysis-events/`, with the same shape as the API's ingestion consumer:
  - long-polls the queue and parses the event;
  - maps the job name back to the job ID, which is the workflow ID;
  - sends `analysisJobEnded({ service: 'transcribe', providerJobId, status, failureReason? })`, then deletes the message.
  - **Unknown workflow** (the job was deleted, or the run already ended): the message is deleted.
  - **Temporal unreachable:** the message is left for SQS to deliver again. After 5 receives it moves to the dead-letter queue.
  - **Duplicates are harmless:** the workflow's handler records the first result for a provider job ID and ignores the rest.
- **The signal handler** is registered when the workflow starts, so an event that arrives before the workflow reaches its `condition()` is still kept.
- **Why the worker:**
  - The events belong to processing, which the worker owns.
  - The worker already has a Temporal client (`TemporalClientModule`).
  - The permission sits with the role that started the job.
- **Alternative: the API consumes the events.** Rejected: it grows the API's role with processing concerns.
- **Alternative: the activity polls `GetTranscriptionJob` with heartbeats.** Rejected: it holds a transcode-queue slot for minutes and doesn't teach the event path. It survives as the fallback in D3.
- **Alternative: async activity completion** (the consumer completes the activity by task token). Rejected for now: a signal shows up as its own event in the workflow history, which is easier to read in the Temporal UI, and it needs no task token stored with the service job.

### D3. When an event is lost

EventBridge delivery is best-effort, so the wait has a fallback:

- The workflow waits up to 10 minutes for the signal, then runs `checkCaptions(providerJobId)` (`GetTranscriptionJob`), and repeats.
- A completed or failed check counts the same as an event.
- One hour after the start it stops and fails the step with `Timed out`.
- A check that itself fails after its retries counts as "still running": the next one, or the event, can still finish the step.
- Timers are cheap in Temporal, and a short clip almost always finishes before the first check.

The same helper serves moderation later: `awaitAnalysisJob(providerJobId, check)`, in `workflows/analysis.ts`, deterministic.

### D4. Finishing, idempotency and cleanup

- **`finishCaptions(jobId, providerJobId)`:**
  - reads `GetTranscriptionJob`;
  - copies the first `Subtitles.SubtitleFileUris` entry to `jobs/<id>/outputs/captions.vtt`, so the stored name is stable whatever Transcribe calls the file;
  - stores `LanguageCode` in `jobs.captions_language` and marks the step `succeeded`;
  - deletes the Transcribe job (its metadata would otherwise stay for 90 days).
- **Transcribe's raw output** (the transcript JSON and the original VTT) goes under `jobs/<id>/analysis/transcribe/`. That's outside `outputs/`, so the API can't read it, and it's removed with the job's other files.
- **Retries:** a retried `startCaptions` that hits `ConflictException` (the name is taken) treats the job as already started and returns the same name. `finishCaptions` is safe to repeat.
- **A retry after the Transcribe job was deleted** finds no job. If `captions_language` is already set, the captions were stored and the step succeeds; otherwise it fails.
- **No detected language** is stored as `und`, which the page labels just `Captions`.
- **Silence:** a transcript with no speech still produces a valid, empty VTT. That counts as success.

### D5. Analysis steps don't decide the job

- `runOutputSteps` keeps failing the job on a failed output step, unchanged.
- `captions` runs in its own branch with its own failure handling. A failure is recorded on the step (`markStepFailed`) and doesn't enter `failures`.
- `qc_review` waits for both branches.
- The reasoning: the reviewer can judge a stream without captions, so a Transcribe outage shouldn't fail jobs. `failed` on the step keeps the problem visible.

### D6. Delivery: a `<track>`, not an HLS subtitle rendition

- `JobOutputs.captions = { url, language } | null`, with a signed link like the preview's.
- The web page adds `<track kind="captions" srclang={language} label={...} src={url}>` to the preview `<video>` and the HLS `<video>`, with `crossOrigin="anonymous"`. The media bucket already allows `GET` from the web origin.
- **Audio-only files** keep the `<audio>` player, with the current caption line shown under it, always on. Browsers draw captions only over a picture: Chrome shows nothing in `<audio>`, nor in a `<video>` whose file has no video track (seen on `dev`, 2026-12-23). The page reads the track's `cuechange` events instead.
- hls.js plays through Media Source Extensions, and native text tracks work alongside it.
- **Alternative: an `#EXT-X-MEDIA:TYPE=SUBTITLES` rendition in the master playlist.** Rejected for now:
  - FFmpeg's MPEG-TS segments don't start at time 0, so the VTT would need an `X-TIMESTAMP-MAP` header to line up;
  - the API would have to sign the subtitle playlist too;
  - the `<track>` works for both players with no playlist changes.

  It's the right move if captions ever need to reach native HLS players such as Safari or TVs.

### D7. Settings, stages and permissions

- **Worker settings:**
  - `CAPTIONS_ENABLED` (boolean, default `true`);
  - `ANALYSIS_EVENTS_QUEUE_URL` and `ANALYSIS_JOB_PREFIX` (required when captions are on).
- **Stage outputs:** `pnpm infra:env dev` writes the queue URL and prefix from the stack's outputs. The e2e Playwright config sets `CAPTIONS_ENABLED=false`. Staging passes them as task environment variables.
- **Infra, in a new `AnalysisEvents` construct:**
  - the queue (SSE, 5 receives before the dead-letter queue);
  - the rule, with a queue policy that lets `events.amazonaws.com` send from that rule's ARN only.
- **`WorkerRole` gains:**
  - `transcribe:StartTranscriptionJob`, `transcribe:GetTranscriptionJob` and `transcribe:DeleteTranscriptionJob` on `arn:aws:transcribe:<region>:<account>:transcription-job/<stack name>-*`;
  - `sqs:ReceiveMessage` and `sqs:DeleteMessage` on the analysis queue.
- **S3 access:** the worker can already read and write under `jobs/`. Transcribe reads the input and writes the output with the caller's permissions when no `DataAccessRoleArn` is given (confirmed by task 1.1).

## Failure modes

| What fails                               | What happens                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Transcribe refuses to start (throttling) | The activity retries with Temporal's policy (3 attempts), then the step fails and the job goes to review.      |
| Event lost                               | The 10-minute check finds the result (D3).                                                                     |
| Worker down when the event arrives       | The message waits in SQS. Messages for a workflow that has ended are dropped.                                  |
| Signal fails repeatedly                  | The message moves to the dead-letter queue after 5 receives, and the 10-minute check still completes the step. |
| Transcribe job fails                     | The step is `failed` with `FailureReason` reduced to one line. The job goes to review.                         |
| Worker restarts while waiting            | Nothing is lost: the wait is workflow state in Temporal, not a running activity.                               |

## Risks / Trade-offs

- **Language identification on short or noisy clips** can pick the wrong language. That's acceptable for review. `LanguageOptions` could narrow it later.
- **Cost:** about $0.024 a minute of audio, in `dev` and `staging` only.
- **The consumer adds a second long-poll loop to the worker.** It shuts down in `onModuleDestroy`, like ingestion, before connections close.
- **Older jobs** have no `captions` step record. The job page already handles missing records.

## Migration Plan

1. Deploy the stage first (`pnpm infra:deploy dev`, then `pnpm infra:env dev`), then run the migration and the apps. A worker without the new settings fails validation only when captions are on.
2. Rollback: set `CAPTIONS_ENABLED=false`. New jobs skip the step, and the rest is unchanged.

## Open Questions

None.

## Task 1.1 results (`dev`, under the worker role, 2026-12-23)

- **S3 identity:** the caller's permissions are enough. No `DataAccessRoleArn`, no extra role.
- **`SubtitleFileUris`:** one `https://s3.<region>.amazonaws.com/<bucket>/<key>` address, with the key `<OutputKey><job name>.vtt`. The file is stored as `binary/octet-stream`, so the copy in D4 sets `text/vtt`.
- **Event:** as documented, with `detail.TranscriptionJobName` and `detail.TranscriptionJobStatus`. It arrived within seconds.
- **No speech** (a plain tone): `COMPLETED`, an empty `WEBVTT` file, and a guessed language (`en-US`).
- **Errors:** a taken name gives `ConflictException`; reading or deleting a job that doesn't exist gives `BadRequestException` ("The requested job couldn't be found").
- **Time:** about 13 seconds from start to finish for a 13-second clip in the check, and 4 seconds for the whole step in the app.
- Transcribe also leaves an empty `.write_access_check_file.temp` beside its output.
