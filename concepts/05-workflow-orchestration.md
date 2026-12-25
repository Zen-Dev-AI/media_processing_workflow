# 5. Workflow orchestration

The processing pipeline is a long-running, parallel, partially failing process that ends by waiting for a person. This doc explains how Temporal runs it: durable execution, the determinism rule, the step graph in code, retries and timeouts, heartbeats, backpressure with task queues, the review gate and reconciliation.

## Durable execution in one paragraph

A Temporal workflow is ordinary async code whose progress is recorded as an **event history** on the Temporal server. When a workflow calls an activity (a function with side effects), Temporal records "activity scheduled", runs it on some worker, and records "activity completed" with its result. If the worker process dies, another worker picks up the workflow and **replays** its code from the start. Each `await` on an activity that already completed returns the recorded result instead of running again. The code then continues from where it stopped. Timers, retries and waits are server-side, so a workflow can sleep for a week without holding a thread.

So you write `await promote(); await probe(); await transcodeAll(); await waitForReview();` and get crash recovery, retries and persistence without writing a state machine.

```mermaid
sequenceDiagram
  participant T as Temporal server
  participant W1 as Worker A
  participant W2 as Worker B
  T->>W1: workflow task (start)
  W1->>T: schedule markRunning
  T->>W1: run markRunning
  W1->>T: completed
  W1->>T: schedule promoteSource
  Note over W1: Worker A crashes
  T-->>T: activity times out, retry scheduled
  T->>W2: workflow task (replay history)
  Note over W2: markRunning result read from history,<br/>not executed again
  T->>W2: run promoteSource (attempt 2)
  W2->>T: completed
```

## Determinism: the one hard rule

Replay only works if the workflow code makes the **same decisions in the same order** every time it runs. The rules:

- **No I/O in workflow code:** no database, HTTP, files or logging libraries. Side effects go in activities, called through `proxyActivities<...>()`.
- **No `Date.now()`, `new Date()`, `Math.random()` or Node timers.** Temporal provides deterministic versions (`sleep`, `uuid4`, workflow time). Stored timestamps come from the database (`now()`) inside activities.
- **Minimal imports.** Workflows import only `@temporalio/workflow`, type-only imports, and the Zod-free contract modules (`steps.ts`, `processing.ts`). Zod, Nest and `@repo/db` would bloat or break the workflow bundle, which runs in an isolated sandbox.
- **Changing a workflow while runs are in flight can break replay.** Jobs can wait at the review gate for days, so new commands go behind `patched()`. The first was `patched('search-attributes')`: upserting an attribute is a command, and an old run replaying it would find no matching event and fail. A recorded history of an old run is replayed in the tests, and fails if the patch is removed. Worker build IDs are the heavier alternative ([Scaling](11-scaling-and-evolution.md#known-limits-and-technical-debt)).
- **A new activity result can be made replay-safe without versioning.** When `markRunning` changed from returning nothing to returning the job's status, the workflow started to branch on it. An old run's history holds an empty result, which decodes as `undefined`, so the check stops only on an explicit status that is not `running` and treats `undefined` as "carry on as before". Old runs replay the same commands, and no `patched()` marker is needed (_stop-run-for-ended-job D3_). The trick works whenever the new value can be designed so that its old absence means the old behavior.

The folder layout makes the boundary visible: `apps/worker/src/workflows/` holds deterministic code, and `apps/worker/src/activities/` holds Nest providers with DI and I/O. The workflow imports activity _interfaces_ only, as types.

The worker bundles the compiled `dist/workflows/index.js` at startup. The first spike proved that Temporal's bundler accepts ESM output from TypeScript 7 (_walking-skeleton D7_).

## The workflow, annotated

Without its error handling, the whole run is five waits:

```ts illustration
await markRunning(jobId); // queued -> running, 10 pending steps
const metadata = await runSourceSteps(jobId); // promote, then probe
await runOutputSteps(jobId, metadata); // outputs side by side
await markAwaitingReview(jobId); // the gate opens
await condition(() => result !== undefined); // no deadline
```

Around it are two safety nets. If `markRunning` reports that the job already ended (a start that timed out but succeeded), the run stops before doing any work. And anything unexpected that is thrown still marks the job `failed`, so no error leaves a job open. The real code is in [`workflows/`](../apps/worker/src/workflows/README.md).

### Fan-out and join with `Promise.allSettled`

The output steps run side by side. The key choice is `allSettled`, not `all`:

- `Promise.all` rejects on the first failure and leaves the other activities running with nobody awaiting them. The requirement is that a failed preview must not stop the HLS stream, so every branch is awaited to its end (_pipeline D4_).
- Each branch records its own failure **immediately** (`markStepFailed`), so the UI shows a failed step while the others are still running.
- The job's error is the **first failure in step order**, not the first in time. That makes the message deterministic and stable across replays and retries.
- `hls()` is a small sub-graph: renditions in parallel, then `hls_playlist` built from the renditions that succeeded, or skipped when none did. The master playlist lists only what exists.

### Deciding what to run: a pure function

`planOutputs(metadata)` (`workflows/plan.ts`) decides which outputs a source needs. It is pure, so it is safe in workflow code and unit-tested without a Temporal server. Its rules: every source gets a preview; a video also gets a thumbnail, a playlist, the 360p rendition, and each taller rendition that isn't taller than the source.

A good habit for any workflow: **push decisions into pure functions** (`planOutputs`, `reviewRefusal`). The workflow becomes a thin script of "call this, then that", and the logic is testable in milliseconds.

## Retries and timeouts, per activity

Each kind of activity gets a policy that matches its failure profile:

| Activities                                                              | Queue     | `startToClose` | Heartbeat | Retries                            | Reasoning                                                                                 |
| ----------------------------------------------------------------------- | --------- | -------------- | --------- | ---------------------------------- | ----------------------------------------------------------------------------------------- |
| Status writes (`markRunning`, `markStepSucceeded`, …)                   | main      | 10 s           | —         | **unlimited**, 1 s → ×2 → max 30 s | Cheap and idempotent. A database outage should delay the status, never lose it.           |
| `promoteSource`, `probeMedia`                                           | main      | 2 min          | —         | 5 attempts, 1 s, ×2                | Network I/O; transient errors are likely. Permanent errors are thrown as non-retryable.   |
| `createThumbnail`                                                       | main      | 2 min          | 30 s      | 3 attempts, 1 s                    | One frame; fast. The heartbeat keeps a dead worker from holding the job up for 2 minutes. |
| `createPreview`, `createHlsRendition`                                   | transcode | 60 min         | 60 s      | 3 attempts, 5 s, ×2                | Long and CPU-heavy. The heartbeat detects a dead worker in a minute, not an hour.         |
| `writeHlsPlaylist`                                                      | main      | 1 min          | —         | 5 attempts, 1 s                    | A small text upload.                                                                      |
| `startCaptions`, `checkCaptions`, `finishCaptions`, `removeCaptionsJob` | main      | 1 min          | —         | 3 attempts, 2 s, ×2                | Each only starts, reads or stores a service job; the workflow does the waiting.           |

Two lessons are built into this table:

- **Never use Temporal's default policy for work that can fail permanently.** The default retries forever, so a failing job would never reach `failed` (_walking-skeleton D8_). Only the status writes retry forever, because they are idempotent and their only failure mode is "the database is unavailable right now".
- **Status writes used to give up after 5 minutes**, which was the main cause of stuck jobs: a run could end while its job still said `running`. Retrying until success removed that cause (_pipeline D10_).

### Retryable and non-retryable errors

Retrying cannot fix some errors: the upload is gone, the file is not media, or ffmpeg is not installed. Retrying those only wastes time and hides the real message. Adapters throw plain domain errors, and activities convert them into non-retryable failures ([`activities/`](../apps/worker/src/activities/README.md)).

A spike finding worth remembering: the SDK types a plain `Error` by its **class name** (`UnsupportedMediaError`), not by its `name` property, so listing `'UnsupportedMedia'` in the retry policy's `nonRetryableErrorTypes` silently did not match. Creating the `ApplicationFailure` explicitly avoids the guesswork (_ingestion D8_).

| Error                                   | Thrown by         | Retryable? | Job message                                                                                         |
| --------------------------------------- | ----------------- | ---------- | --------------------------------------------------------------------------------------------------- |
| `SourceMissing`                         | `promoteSource`   | No         | `promote: Uploaded file is no longer available`                                                     |
| `UnsupportedMedia`                      | `probeMedia`      | No         | `probe: Unsupported media: no audio or video stream found`, or `… this file format is not accepted` |
| `MediaToolsMissing`                     | output activities | No         | `thumbnail: Media tools are not available on the worker`                                            |
| ffmpeg non-zero exit                    | transcoder        | Yes (3)    | `preview: Transcoding failed` (`thumbnail: Could not create the thumbnail`)                         |
| S3 or network error in promote or probe | storage adapters  | Yes        | First line of the error, made safe                                                                  |
| Storing an output fails                 | output activities | Yes        | `<step>: Could not store the output`                                                                |
| Activity timeout                        | Temporal          | Yes        | `Timed out`                                                                                         |

Error messages shown to users are a **single safe line**: first non-empty line only, whitespace collapsed, at most 500 characters (`toSafeErrorMessage`). ffmpeg's stderr goes to the worker log, never to the user. That sanitizing happens where the data is written (the activity), so no caller can store a stack trace (_walking-skeleton D9_).

## Recording steps: who knows what

A subtle design question: which code records each step's status? The answer follows from **who has the information** (_pipeline D3_):

- **Only the activity sees each attempt.** Retries happen inside Temporal, invisible to workflow code. So the activity records `running` with the attempt number at the start of every attempt, and records each attempt's error message. It does this through `StepRecorder.run(jobId, step, options, work)`.
- **Only the workflow can wait out an outage.** An activity has 3 to 5 attempts, and a refused connection fails in milliseconds. So once the activity has completed, the workflow calls `markStepSucceeded`, which retries without limit. Temporal already holds the activity's result, so the transcode never runs again (_ride-out-outages-and-fix-rate-limit-ips D1_).
- **Only the workflow knows an attempt was the last.** After a failed attempt, the activity cannot tell whether another one follows. So it leaves the step `running` with the error, and the workflow calls `markStepFailed` once the activity has failed for good.

Some details that follow from it ([`steps/`](../apps/worker/src/steps/README.md)):

- **The start and error writes are best effort.** They wait at most 5 seconds for Postgres. During an outage the page can show a step as `pending`, or with an old attempt number. `markStepSucceeded` gets the attempt number and start time from the activity and fills them in.
- **A step's own error is always the one thrown.** If the failed write replaced it, a permanent failure such as `UnsupportedMedia` would look like a database error and be retried.
- **What a step found is stored with its success:** the probe's metadata and the captions' language, in the same transaction.
- **Runs from before this change** have no such commands in their history. `patched('step-success-writes')` keeps them on the old path, where the activity writes its own success.

Rejected alternatives: a `markStepRunning` activity as well (another activity per step, and blind to attempts), waiting for Postgres inside the activity (a waiting transcode holds a worker slot, and a restart loses its work), or a Temporal interceptor that records every activity (more magic, and it would have to dig the job ID and step name out of arguments).

## Heartbeats: noticing a dead or stuck step quickly

A 1080p transcode can take many minutes, so its `startToCloseTimeout` is 60 minutes. Without anything else, a worker that crashes mid-transcode would be noticed only after an hour. Heartbeats fix that. The activity heartbeats at most once a second while it advances, and Temporal fails the attempt if no heartbeat arrives within the 60-second `heartbeatTimeout`.

One heartbeat covers the whole attempt, and each part calls it when it has really moved (_harden-media-inputs-and-heartbeats D3, D4_):

| Part      | Counts as moving                                                                               |
| --------- | ---------------------------------------------------------------------------------------------- |
| Download  | Bytes received from S3                                                                         |
| Transcode | An ffmpeg progress block whose frame count, output size or position changed, duration or not   |
| Upload    | Each 64 KiB sent to S3. The SDK's own progress event comes only once per finished part (5 MiB) |

A timer would be simpler, but it only proves that the worker is alive. ffmpeg keeps printing progress blocks while its input is stuck, so blocks that repeat the same numbers are ignored and a stuck step times out. When Temporal cancels the activity, the download, ffmpeg and the upload all stop.

The percentage comes from ffmpeg's `-progress pipe:1` output (`out_time_us` divided by the duration). A file with no known duration, such as a browser recording, has no percentage until it ends, but it still heartbeats. Note the two separate rates: heartbeats every second (cheap, for liveness) and database writes every 2 seconds (more expensive, for the UI). A failed progress write is logged, never fatal, because progress is cosmetic.

The thumbnail has no progress to report, so it heartbeats on a 5-second timer with a 30-second timeout. That only proves the worker is alive. A stuck ffmpeg is still caught by `startToCloseTimeout`.

Each attempt works in its own temp folder, `media-worker/<jobId>/<step>-<attempt>`, removed in `finally`; the job's folder goes with its last attempt. A retry never sees a half-written file from a crashed attempt. A crash skips `finally`, so a retry also removes that step's earlier attempts, and a worker removes job folders untouched for 2 hours when it starts (longer than any attempt can run, so a folder in use is never removed). Uploads to S3 put HLS segments before their playlist, so a playlist never points at missing segments.

## Two task queues: backpressure by design

Temporal workers **pull** tasks from named queues, and each worker caps how many activities it runs at once. This project uses that as its backpressure mechanism (_pipeline D6_):

| Queue                        | Runs                                                                                     | Concurrency per worker              |
| ---------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------- |
| `media-processing`           | workflow tasks, status writes, promote, probe, thumbnail, playlist, captions, reconciler | SDK default                         |
| `media-processing-transcode` | `createPreview`, `createHlsRendition`                                                    | `TRANSCODE_CONCURRENCY` (default 2) |

Why it matters:

- **With one queue and the default concurrency**, ten simultaneous uploads would start forty ffmpeg processes on one machine and thrash it.
- **With one queue and a low limit**, cheap status writes and probes would wait behind hour-long transcodes, and the UI would lag.
- **With two queues**, slow CPU work is capped while fast work flows. Extra transcodes simply wait in the queue (their steps stay `pending`), and `scheduleToStart` is unbounded so they never time out waiting.

The transcode queue's name is **derived**, not configured: it is the main queue's name with `-transcode` appended.

Workflow code cannot read configuration (that would be I/O), so it derives the name from its own run's queue. The e2e suite runs on `media-processing-e2e` and automatically gets `media-processing-e2e-transcode`, which keeps test work and dev work apart on a shared Temporal server.

Today one worker process polls both queues. Scaling out means more worker processes, or separate deployments per queue sized to their own load ([Scaling](11-scaling-and-evolution.md#1-transcode-cpu-first-and-by-far-the-biggest)).

## Waiting for a managed service

`captions` hands the work to Amazon Transcribe, which reports back when it's done. There are three ways to wait:

| Approach                                  | Cost                                                       | Verdict                                         |
| ----------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------- |
| An activity polls until the job ends      | Holds a worker slot for minutes; a restart starts it again | Rejected                                        |
| Complete the activity later by task token | The token has to be stored with the service's job          | Rejected: harder to see in the history          |
| Start the job, then wait for a signal     | A queue and a consumer                                     | Chosen, with a check every 10 minutes as backup |

So the step is a short sequence: start the service job, sleep until its event or a check says it ended, store the captions, record the success, and only then delete the service job, because a repeat would still need it.

- **Signal here, Update at the review gate.** Nobody waits for an answer to "the job ended", so a signal fits. A reviewer needs to know whether the decision was accepted.
- **The signal handler is set before the first `await`,** so an event that arrives before the workflow is ready to wait is kept.
- **Every step can repeat.** The service job's name comes from the job ID, so a retried start finds the name taken and carries on. A duplicate event changes nothing: the first result wins.
- **Runs that began before this step existed** replay without it, behind `patched('captions')`.

The full path is in [`transcribe/`](../apps/worker/src/transcribe/README.md) (_add-captions D2 to D4_).

## The review gate

When the outputs are ready, the job waits for a human with **no deadline**. In Temporal this costs nothing: the workflow is blocked in `condition(() => result !== undefined)`, and no worker holds it in memory.

### Why a Workflow Update and not a Signal

Temporal has two ways to send data into a running workflow:

- A **Signal** is fire-and-forget. The caller learns only that Temporal accepted the message, not whether the workflow accepted the decision.
- An **Update** is request/response. A **validator** runs first and can refuse the Update before anything is recorded in history. Then a **handler** runs and returns a value to the caller.

A review must be refused while outputs are still being made, refused a second time, and refused without a note. The API must tell the user which of these happened. A Signal could not do that, and two quick clicks could both be "sent" (_pipeline D13_). Another rejected alternative was the API writing the decision to Postgres while the workflow polls for it: polling fills the history, and the database would be deciding workflow state behind Temporal's back.

The Update has two halves:

- **The validator** refuses a decision while the outputs aren't ready, after one was accepted, or when a rejection has no note. It runs before anything is recorded, so a refused Update leaves no trace in the run's history.
- **The handler** remembers the decision, waits until Postgres says `awaiting_review`, writes the result through a guarded update, and returns it to the caller.

How the API maps outcomes (`apps/api/src/jobs/job-reviewer.ts`, 10 seconds to be accepted, then 3 to be recorded):

| Outcome                                                    | HTTP                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------- |
| Recorded                                                   | `200` with the job, now `succeeded` or `rejected`                   |
| Body invalid, or a rejection without a note                | `400`                                                               |
| Refused, or the run already completed (`WorkflowNotFound`) | `409 The job is not awaiting review`                                |
| Accepted, but not recorded within 3 more seconds           | `202` with the job, still `awaiting_review`                         |
| Temporal unreachable, or not accepted within 10 s          | `503`: the decision may still go through, and is safe to send again |

The deadlines bound only how long the API waits. They don't cancel the Update. Two details make that safe (_confirm-accepted-reviews D1, D2_):

- **Accepted and recorded are separate waits.** An accepted Update is in the run's history, so it will be recorded even if `markReviewed` is still retrying because Postgres is down. That is a `202`, not an error. A refused Update also ends the first wait normally: only its result says it was refused.
- **The Update ID is a hash of the decision, note and reviewer.** The same decision sent again joins the first one. A different decision needs a different ID, because Temporal ignores the arguments of an ID it already has: with one ID per job, a reject would be answered with the earlier approve.

### The ordering race, and why `decision` is set before the first `await`

Two subtle races, both covered by tests:

1. **The UI can see `awaiting_review` before the workflow does.** `markAwaitingReview` writes Postgres, and the browser can see the change and send a review before the workflow has processed that activity's completion. So the gate opens (`awaitingReview = true`) _before_ the write, and the handler waits for `awaitingReviewRecorded` before calling `markReviewed`, whose guard needs the `awaiting_review` status in Postgres.
2. **Two Updates at once.** Handlers can interleave at `await` points. Setting `decision` synchronously, before the first `await`, means the second Update's validator already sees `decided: true` and refuses it.

Note that `rejected` **completes** the run (it returns a result) while a failure **fails** it. A rejection is a decision, not an error, and the reconciler relies on that difference.

## Finding a run: search attributes

Without help, every run looks alike in Temporal: `processJob`, a UUID, `Running`. So each run carries six **search attributes** (`JobStatus`, `FailedStep`, `ReviewDecision`, `HasVideo`, `SourceHeight`, `SourceDurationSeconds`) that the Workflows list can filter on, such as `FailedStep = 'hls_720p' AND SourceHeight >= 2160`.

- **An index, not the record.** The workflow upserts them after the activity that wrote Postgres. They can lag, never lead. A terminated run's `JobStatus` stays at its last value, because no code runs.
- **Summaries for reading, attributes for finding.** The file name is the run's summary, and each activity is labelled with its step. Neither is searchable. No attribute holds personal data, because Temporal's index is another place it would have to be deleted from.
- **Fail at startup, not on the first job.** An upsert of an unregistered attribute fails the workflow task over and over, so the run stalls. The worker asks the server about each attribute before it starts polling, and exits with the missing names.

## Reconciliation: the safety net

Status writes retry until they succeed, so a database outage only delays them. What remains are runs that ended **from outside** the workflow code: terminated, reset or timed out by an operator in the Temporal UI. Their jobs would say `running` forever.

A **Temporal Schedule**, `reconcile-jobs-<task queue>`, starts the `reconcileJobs` workflow every `RECONCILE_INTERVAL` (2 minutes) with overlap policy `SKIP`. The worker creates it at startup, or updates it if it exists, keeping its paused state. The workflow finds open jobs (`queued`, `running`, `awaiting_review`) not seen alive for 2 minutes, least recently seen first, up to 100, and describes each one's run:

| Run status                             | Job becomes                                      |
| -------------------------------------- | ------------------------------------------------ |
| `RUNNING`, or no run                   | unchanged; only its check time is recorded       |
| `COMPLETED`                            | `succeeded` or `rejected`, from the run's result |
| `FAILED`                               | `failed`, with the run's failure message         |
| `TERMINATED`, `TIMED_OUT`, `CANCELLED` | `failed`: "Processing ended unexpectedly"        |

Its `running` steps then fail with the same message, and its `pending` steps are skipped, through the same guarded writes, so a reconcile racing a late status write cannot overwrite a final status.

**Seen alive** means written, or found still running by a check, which records `reconciled_at` (_harden-for-growth D1_). Jobs that legitimately wait, for review or a long transcode, have no new writes. If the query ordered by `updated_at` alone, 100 of them would fill every batch, and a job whose run really ended would never be reached. Ordering by `greatest(updated_at, reconciled_at)` rotates them to the back instead. A partial index on that expression, for open statuses only, serves the query, and the notify trigger ignores a change to `reconciled_at` alone, so a check never makes pages refetch.

Why this works: the workflow **fails its run with the job's own error message** (`failJob` throws `ApplicationFailure` with `"<step>: <message>"`). So the reconciler can recover the exact message from Temporal even if the database write never landed.

Alternatives rejected (_pipeline D10_):

- **A cron job in the API (`@nestjs/schedule`).** Every API instance would run it. A Temporal Schedule runs once per interval however many workers exist, survives restarts, and shows up in the Temporal UI.
- **A database timeout** ("fail jobs running longer than an hour"). A long transcode is not stuck. Only Temporal knows whether the run has ended.

The Schedule ID includes the task queue for the same reason the transcode queue name does: the e2e worker shares the Temporal server with dev, and a shared ID would let one take over the other's Schedule.

## Testing workflows

- **Workflow tests** run on Temporal's time-skipping test server with mocked activities. Retry backoff that would take minutes runs instantly (_walking-skeleton D14_).
- **A trap at the review gate:** awaiting a result on the time-skipping client lets the server jump time forward whenever the run is idle. A run waiting at the gate has no timer, so the server jumps to the run's timeout, and the next Update finds no run. Tests that reach the gate await the result on a plain client instead.
- **Pure functions** (`planOutputs`, `reviewRefusal`) are tested without any server.
- **Activities** that depend on SQL run against PGlite. The transcoder and prober run the real ffmpeg and ffprobe against tiny committed fixtures: over a local HTTP server for the prober and the thumbnail, the way signed S3 URLs are served in production, and as local files for transcodes, as the downloaded copy is.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>Why Temporal instead of a queue and a state column?</strong></summary>

The pipeline needs per-step retries and timeouts, parallel fan-out and join, waiting days for a human, and crash recovery. With a queue you write all of that yourself, as a state machine spread across handlers. With durable execution you write straight-line async code, and the engine persists progress and replays after crashes. The costs: an operational dependency, the determinism rule, and workflow versioning.

</details>

<details>
<summary><strong>Why must workflow code be deterministic? Give examples of what breaks it.</strong></summary>

After a crash, Temporal replays the workflow code against its recorded history. The code must make the same calls in the same order. `Date.now()`, `Math.random()`, network or database calls, and reading configuration all differ between runs. Changing the code while runs are in flight also breaks replay. Side effects go in activities. Time and randomness come from Temporal's deterministic APIs.

</details>

<details>
<summary><strong>Why Promise.allSettled for the output steps?</strong></summary>

`Promise.all` rejects on the first failure and leaves the other activities running unobserved. The requirement is that one failed output must not stop the others, so every branch runs to the end. Each failure is recorded immediately, and the job's message is the first failure in step order, which is deterministic.

</details>

<details>
<summary><strong>A transcode takes 40 minutes. The worker dies at minute 10. When does the system notice, and what happens?</strong></summary>

With only a 60-minute `startToCloseTimeout`, it would notice at minute 60. The activity heartbeats up to once a second while bytes or frames move, and `heartbeatTimeout` is 60 seconds, so Temporal fails the attempt about a minute after the crash and retries it on another worker, in a fresh temp folder. The step shows attempt 2.

</details>

<details>
<summary><strong>How do you stop ten uploads from launching forty ffmpeg processes?</strong></summary>

Transcodes run on their own task queue, and each worker polls it with `maxConcurrentActivityTaskExecutions = TRANSCODE_CONCURRENCY` (2). Extra work waits in the queue, which is pull-based backpressure. Cheap work (status writes, probes) is on another queue, so it is not stuck behind transcodes.

</details>

<details>
<summary><strong>Which errors should not be retried, and how do you tell Temporal?</strong></summary>

Errors that retrying cannot fix: the source is missing, the file is not media, or ffmpeg is not installed. Activities convert those domain errors into `ApplicationFailure.create({ nonRetryable: true, type })`. A gotcha: the SDK names a plain `Error` by its class name, so relying on `nonRetryableErrorTypes` with the `name` property silently fails to match.

</details>

<details>
<summary><strong>Why is the review a Workflow Update and not a Signal?</strong></summary>

A Signal is fire-and-forget: the API could not tell the user that the job was not awaiting review, or that the decision was stored, and double clicks would both be "sent". An Update has a validator that can refuse before anything is recorded, and a handler that returns a result. So the HTTP response is the workflow's own answer: 200, 409 or 400. It is 202 when the decision was accepted but isn't recorded yet, and 503 when nothing accepted it in time.

</details>

<details>
<summary><strong>How do you handle a workflow that was terminated by an operator?</strong></summary>

The workflow code never runs again, so its job would stay `running`. A Temporal Schedule runs a reconciler every 2 minutes. It finds open jobs untouched for 2 minutes and describes each run. Terminated, timed-out and cancelled runs make the job `failed`, a failed run's own message is copied to the job, and completed runs take their result. All of it uses guarded writes that only touch open jobs, so a final status is never overwritten.

</details>
