# Temporal UI tour

How to read the Temporal UI the way an on-call engineer does in production, using this project's workflows. It's written for the staging stage (Temporal Cloud, namespace `space1.tm5a6`), but everything except the Usage and metrics parts works the same on the local dev server at `http://localhost:8233`.

Open it from [cloud.temporal.io](https://cloud.temporal.io): **Namespaces → `space1.tm5a6` → Workflows**. Start a job in the staging web app first, so there's something running to look at.

## What runs in this namespace

| What                               | Workflow ID                         | Task queue                                                     |
| ---------------------------------- | ----------------------------------- | -------------------------------------------------------------- |
| `processJob`, one per job          | the job's ID (a UUID)               | `media-processing`; transcodes on `media-processing-transcode` |
| `reconcileJobs`, run by a Schedule | `reconcile-jobs-media-processing-…` | `media-processing`                                             |

The job ID is the workflow ID, so the job page's URL and the UI point at the same thing. Copy an ID from the web app and paste it into the UI's search.

## 1. The Workflows list: "is anything wrong right now?"

This is the first screen on call.

- **Filter by status.** `Running`, `Failed`, `Timed out`, `Terminated`, `Completed`. In production, people check "anything Failed in the last hour?" and "is Running growing faster than usual?". A pile of Running workflows that never finish is the classic sign of a stuck dependency.
- **Filter by type and ID.** `WorkflowType = "processJob"` separates jobs from the reconciler. An exact Workflow ID finds one customer's job.
- **Search attributes.** Teams add custom ones (customer ID, tenant, plan) so support can find "all jobs for customer X". This project indexes facts about the job: see [Find a job](#find-a-job).
- **Saved views.** Teams keep views like "Failed processJob, last 24 h" so on-call starts from one click.

### Find a job

Every `processJob` run carries six search attributes. Paste a query into the Workflows list's filter:

| Question                                                        | Query                                                                                         |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| What's waiting for review?                                      | `JobStatus = 'awaiting_review'`                                                               |
| What's been waiting for over a day?                             | `JobStatus = 'awaiting_review' AND StartTime < '2026-12-22T00:00:00Z'` (use yesterday's date) |
| Which jobs failed at the 720p rendition since a deploy?         | `FailedStep = 'hls_720p' AND CloseTime > '2026-12-23T09:00:00Z'`                              |
| Which jobs failed after the file was read, or outside any step? | `JobStatus = 'failed' AND (FailedStep IS NULL OR FailedStep != 'probe')`                      |
| Which sources were 1080p or taller?                             | `HasVideo = true AND SourceHeight >= 1080`                                                    |
| Which were longer than 10 minutes?                              | `SourceDurationSeconds > 600`                                                                 |
| What was rejected this week?                                    | `ReviewDecision = 'reject' AND CloseTime > '2026-12-21T00:00:00Z'`                            |

To count instead of list: `temporal workflow count --query "JobStatus = 'failed'"`.

- **Postgres is the record; these are an index.** Each one is written just after Postgres, so it can lag by a moment but never lead. If a run is terminated, no workflow code runs, so its `JobStatus` keeps its last value: check the run's own status too.
- **`!=` skips runs where the attribute isn't set.** Add `IS NULL` to include them, as in the query above for failures outside any step.
- **No personal data.** Attributes hold statuses, step names and media facts. The file name is the run's summary, which is shown but can't be searched.
- **Older runs have none.** Runs started before the attributes were added finish without them.

## 2. One workflow: "where is this job, and why?"

Open a `processJob` run.

- **Summary:** status, start and close time, task queue, and the run's input (the job ID and file key).
- **Timeline and event history:** every step as an event, in order. `ActivityTaskScheduled` → `Started` → `Completed` shows each activity (`promoteSource`, `probeMedia`, the transcodes, `createThumbnail`, `writeHlsPlaylist`, the status updates) and its duration. The timeline view shows where the time went: here, almost all of it is the transcodes.
- **Inputs and results:** each activity's arguments and return value. This is how you check what the code actually saw, without adding logs.
- **Waiting for a service:** the `captions` step shows `Captions: start`, then a `TimerStarted` (the 10-minute fallback). When Transcribe finishes there's a `WorkflowExecutionSignaled` event named `analysisJobEnded`, the timer is cancelled and `Captions: store` runs. A `Captions: check` in the history means the event was late or lost.
- **The review gate:** the workflow waits in `condition()` until the `submitReview` update arrives. In the history that's a gap after the `awaiting_review` status update, then a `WorkflowExecutionUpdateAccepted` event when someone approves or rejects in the web app.

In production, this view answers "the customer says their job is stuck: where?" in seconds, which is a big part of why teams adopt Temporal.

### Debugging a job, step by step

1. **Find it.** `FailedStep = 'hls_720p'` for a pattern, or paste the job's ID for one job. The list shows whether it's one file or many.
2. **Read the header.** The summary is the file name, and the details give the job's ID, size and type. **Current details** say what the run is doing or how it ended: `Processing`, `Waiting for review since 2026-12-23 19:26 UTC`, `Failed at HLS 720p`. A worker must be running to show them.
3. **Read the timeline.** Each activity is labelled in the web app's words (`Read metadata`, `HLS 720p`, `Record failed: HLS 720p`), so the two renditions can be told apart although both are `createHlsRendition`.
4. **Open the red one.** Its failure's `type` and `message` say whether it's a bad file (`UnsupportedMedia`) or ours, and the attempt number says whether retries were tried.
5. **Compare with others.** Filter on what it has in common with other failures, such as `FailedStep = 'hls_720p' AND SourceHeight >= 2160`.

## 3. Pending activities: "what is it waiting on?"

For a running workflow, the **Pending Activities** section shows each activity in flight:

- **Attempt:** which retry this is, out of the policy's maximum (for example 5 for `probeMedia`, 3 for transcodes).
- **Last failure:** the error message and stack from the last attempt. A transcode failing with the same FFmpeg error on every attempt is a bug; a timeout that clears up is a flaky dependency.
- **Next attempt** and **heartbeat:** transcodes heartbeat every few seconds (60 s timeout). A stale last heartbeat means the worker died mid-transcode, and Temporal retries the activity on another worker.

This is where a stuck job really shows: the workflow is Running, but one activity has been retrying for an hour.

## 4. Stack trace and queries

- **Stack trace:** for a running workflow, the line where the workflow code is waiting (for example the `condition()` of the review gate). It needs a worker to be running, because the worker answers it by replaying the history.
- **Queries:** read-only questions the workflow answers from its state. This project doesn't define any; it exposes state through the database and the `submitReview` update instead.

## 5. Workers and task queues: "is anything picking up work?"

Open a task queue (from a workflow's summary, or the **Workers** tab):

- **Pollers:** the workers currently polling, with their identity and last poll time. **No pollers means no worker is running**, and every workflow on that queue stalls silently. This is the first thing to check when everything is Running and nothing moves.
- `media-processing` and `media-processing-transcode` should both show the staging worker. The transcode queue is separate so `TRANSCODE_CONCURRENCY` limits only transcodes.
- **Backlog:** tasks waiting for a worker. A growing backlog with pollers present means the workers are at capacity: scale out, or raise concurrency.

## 6. Schedules

**Schedules** lists `reconcile-jobs-media-processing`: its interval (`RECONCILE_INTERVAL`, 2 minutes), recent runs and the next one. You can pause it or trigger it once. In production, Schedules replace cron jobs, and their pause and backfill buttons are used during incidents and migrations.

## 7. Actions: what teams do from the UI, and what they leave to code

| Action               | What it does                                                | When teams use it                                                                 |
| -------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Cancel**           | Asks the workflow to stop; its code can clean up            | A customer cancelled; the workflow handles cancellation                           |
| **Terminate**        | Stops it at once; no code runs                              | A runaway or poisoned workflow. Here, the reconciler then marks the job `failed`  |
| **Reset**            | Re-runs from an earlier event, as a new run                 | After deploying a bug fix: replay failed runs from before the failing step        |
| **Signal / Update**  | Sends input to a running workflow                           | Rarely by hand; normally the app does it (here, the web app sends `submitReview`) |
| **Batch operations** | Cancel, terminate or reset many workflows matching a filter | Incident cleanup, after a bad deploy                                              |

Production teams restrict these with roles: most engineers get read-only access, and terminate or reset go through on-call or a runbook. Anything routine (approving a job, retrying a step) belongs in the app's own UI and API, not in the Temporal UI.

## 8. Namespace health: usage, metrics and alerts

- **Usage:** Temporal Cloud bills by actions (workflow starts, activities, signals, timers, heartbeats) and storage. Each job here is tens of actions; a walkthrough costs cents. Teams watch this page after shipping a new workflow, because a chatty heartbeat or a tight polling loop shows up as a jump in actions.
- **Retention:** closed workflows stay visible for the namespace's retention period, then disappear. That's why the UI isn't an audit log: the app's own database is.
- **Metrics and alerts:** the UI is for investigating, not watching. Teams export Temporal Cloud's metrics (an OpenMetrics endpoint) and the SDK's worker metrics to Prometheus/Grafana or Datadog, and alert on:
  - workflow failure rate (failed or timed-out executions per minute, by workflow type);
  - schedule-to-start latency (how long tasks wait for a worker: high means workers are down or saturated);
  - task queue backlog;
  - activity failures and retries, by activity type;
  - the action rate, against budget.

  Then on-call starts from the alert and opens the UI on the affected workflows.

## What this project could add later

- Worker metrics exported to a dashboard, and alerts on the signals above.
