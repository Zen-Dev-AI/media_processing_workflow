# UX walkthrough

Findings from walking through the app locally (`pnpm dev`, the `dev` AWS stage, signed in as the development user). Each flow lists what works and what doesn't. Issues get an ID so they can be referenced from a fix or an OpenSpec change.

Status: `open` (found, not decided), `planned` (a change will fix it), `fixed`, `won't fix` (with the reason).

## Summary

| ID    | Flow             | Issue                                                                                                | Severity | Status |
| ----- | ---------------- | ---------------------------------------------------------------------------------------------------- | -------- | ------ |
| UX-1  | Upload           | Success message stays after the job is already processed                                             | Low      | open   |
| UX-2  | Upload           | List says "No jobs yet" until the upload event arrives                                               | Medium   | open   |
| UX-3  | Upload           | No upload progress or cancel for large files                                                         | Medium   | open   |
| UX-4  | Upload           | "awaiting review" rows have no call to action                                                        | Medium   | open   |
| UX-5  | Global           | Template branding: "Starter" header, "Monorepo Starter" tab title, starter hero on the home page     | Low      | open   |
| UX-6  | Upload           | Unstyled native file input, no drag-and-drop                                                         | Low      | open   |
| UX-7  | Failed job       | A failed job offers no next step (upload again, remove)                                              | Medium   | open   |
| UX-8  | Failed job       | The error names the internal step (`probe:`), not the label shown ("Read metadata")                  | Low      | open   |
| UX-9  | Upload           | A file with a media extension but no media is only caught after upload                               | Low      | open   |
| UX-10 | Jobs list        | The table scrolls sideways in a narrow window; "Finished" is cut off                                 | Low      | open   |
| UX-11 | Worker crash     | The thumbnail step has no heartbeat, so a crash holds the job up for its full 2 minutes              | Medium   | fixed  |
| UX-12 | Worker crash     | The job page shows steps as `running` while no worker is alive, with no hint of a delay or retry     | Low      | open   |
| UX-13 | Worker crash     | The worker never removes a job's temp folder, and a crash leaves partial files in it                 | Medium   | fixed  |
| UX-14 | Stuck job        | A job whose run was stopped at review is `failed` for good, although every output is there and plays | Medium   | open   |
| UX-15 | Database down    | Every action fails with a bare "Internal server error" (500), not "try again shortly" (503)          | Medium   | fixed  |
| UX-16 | Database down    | The upload says "processing will start shortly" while no job can be created, and nothing corrects it | Medium   | open   |
| UX-17 | Set-aside events | Events are listed by upload ID, not by file name                                                     | Low      | open   |
| UX-18 | Database down    | Reloading a page during an outage sends a signed-in user to the sign-in page                         | Medium   | open   |
| UX-19 | Review           | Approving reloads the video players and the thumbnail, so the page flashes empty                     | Low      | open   |
| UX-20 | API unreachable  | The browser's own "Failed to fetch" is shown when the API can't be reached                           | Medium   | open   |

Severity: **High** blocks or misleads the user; **Medium** slows them down or leaves them unsure what happened; **Low** is polish.

## Flows at a glance

Every flow worth trying, with what should happen. The steps come from the code and the e2e suite. The flows with a link were also walked through by hand and are written up below.

Start the project first ([Running locally](running-locally.md)) and open http://localhost:3000. The sample files are in `test-fixtures/media/`.

### Main flows

| Flow                                           | Try it                                                              | What should happen                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Sign up                                        | **Sign up**, with a new email and a password of 8 to 128 characters | You land on Jobs, signed in                                                       |
| Sign in                                        | Open `/jobs` while signed out                                       | You're sent to sign in, then back to the page you asked for                       |
| Stay signed in                                 | Reload any page                                                     | Still signed in: the refresh cookie gets a new access token                       |
| Upload ([flow 1](#1-upload-2026-12-16))        | Choose `clip.mp4`, then **Upload**                                  | The job appears by itself and goes `running` → `awaiting review` in a few seconds |
| Follow a job                                   | Click the file name while it's running                              | The step graph updates live. Renditions taller than the source are `skipped`      |
| Audio only                                     | Upload `tone.m4a`                                                   | An audio preview, with no thumbnail or HLS stream                                 |
| Approve ([flow 6](#6-review-a-job-2026-12-23)) | Watch the outputs, then **Approve**                                 | The job is `succeeded` and the page says when it was approved                     |
| Reject                                         | Write a note, then **Reject**                                       | The job is `rejected` with the note shown, and the outputs stay                   |
| Sign out                                       | **Sign out**                                                        | Back to sign in, and the signed-in pages are closed                               |

### Breaking and error flows

| Flow                                                                                           | Try it                                                                               | What should happen                                                                          |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Wrong password                                                                                 | Sign in with a wrong password                                                        | "Email or password is wrong", the same as for an unknown email                              |
| Too many attempts                                                                              | Get it wrong six times within 15 minutes                                             | "Too many attempts, try again later"                                                        |
| Email already used                                                                             | Sign up with an existing email                                                       | "An account with this email already exists"                                                 |
| Wrong kind of file                                                                             | Choose a `.txt` file                                                                 | "Only audio and video files are accepted", and nothing is sent                              |
| Not really media ([flow 2](#2-a-failed-job-debugged-with-temporal-2026-12-21))                 | Upload `not-media.mp4`                                                               | The job is `failed` at "Read metadata", and later steps are `skipped`                       |
| Reject without a note ([flow 6](#6-review-a-job-2026-12-23))                                   | **Reject** with an empty note                                                        | "A note is required to reject", and nothing is sent                                         |
| Decide twice                                                                                   | Open the job in two tabs, approve in one, then reject in the other before it updates | "The job is not awaiting review". The first decision stands                                 |
| Unknown job                                                                                    | Open `/jobs/` with a made-up ID                                                      | "Job not found"                                                                             |
| Worker crash ([flow 3](#3-a-worker-that-dies-mid-job-2026-12-23))                              | Kill the worker during a transcode, then restart it                                  | The interrupted steps run again as attempt 2, and the job finishes                          |
| Run terminated ([flow 4](#4-a-run-stopped-from-outside-repaired-by-the-reconciler-2026-12-23)) | Terminate the run in Temporal                                                        | Within about 4 minutes the job is `failed` with "Processing ended unexpectedly"             |
| Database down ([flow 5](#5-the-database-goes-down-during-an-upload-2026-12-23))                | Stop Postgres, then upload                                                           | "The service is temporarily unavailable, try again shortly"                                 |
| Database down mid-upload ([flow 5](#5-the-database-goes-down-during-an-upload-2026-12-23))     | Stop Postgres while a file uploads, for over 5 minutes                               | The upload shows under **Set-aside events**, and **Move back for handling** creates the job |
| Live updates blocked                                                                           | Block `/job-events` in the browser's dev tools                                       | The pages poll instead and still update                                                     |

## Walkthroughs

### 1. Upload (2026-12-16)

Uploaded `test-fixtures/media/clip.mp4` (1 s, 320x240, 10 KB) from the Jobs page. From clicking Upload to the job showing `awaiting review` took about 2 seconds.

**Works well**

- Upload stays disabled until a valid file is chosen.
- A non-media file ("Only audio and video files are accepted") and a file over 500 MB ("Files must be 500 MB or smaller") are rejected inline, before anything is sent.
- The file picker is limited to `audio/*,video/*`.
- The job list updates live without a reload: the new row went `running` → `awaiting review` on its own, with the media summary (`0:01 · 320x240 · h264 / aac`).
- The file name links to the job page.

**Issues**

- **UX-1: the success message goes stale.** "Uploaded clip.mp4, processing will start shortly" stays on the form after the job has reached `awaiting review`. It only clears when another file is chosen. _Where:_ `apps/web/src/pages/_signed-in/jobs/components/upload-form.tsx`.
- **UX-2: the form and the list disagree for a moment.** Right after the upload, the form says it succeeded while the list says "No jobs yet". The job only appears once S3's event has come through SQS and the API has created it. That was too quick to notice here, but with a slow event the user sees an empty list after a successful upload. _Idea:_ a placeholder row ("clip.mp4: waiting to start") until the job appears.
- **UX-3: no upload progress or cancel.** Only "Uploading clip.mp4..." is shown, with no percentage and no way to cancel. Near the 500 MB limit that's minutes of a static line. The upload uses `fetch`, which can't report upload progress, so showing it needs `XMLHttpRequest` (`upload.onprogress`) and an abort. _Where:_ `apps/web/src/api/uploads.ts`, `upload-form.tsx`.
- **UX-4: "awaiting review" doesn't prompt you to act.** The status says a decision is needed, but the row offers nothing beyond the file-name link: no "Review" button, and only the file name is clickable, not the row.
- **UX-5: leftover template branding.** The header says "Starter" and the tab title is "Monorepo Starter".
- **UX-6: plain file input.** The browser's default "Choose File" control, with no drag-and-drop area.

### 2. A failed job, debugged with Temporal (2026-12-21)

Uploaded `test-fixtures/media/not-media.mp4`: 38 bytes of text with an `.mp4` name, so it passes the upload form's checks (the browser reports `video/mp4` from the extension). The job ended `failed` about 2 seconds later.

**What the user sees**

1. **Jobs list:** the row is `failed`, with the reason under it in red: `probe: Unsupported media: no audio or video stream found`. No media summary.
2. **Job page** (click the file name):
   - the same message under the title;
   - "Finished" shows `(1.8s)`;
   - in the step graph, `Store source` succeeded (0.6 s), `Read metadata` is red with the reason, and every later step, through `QC review`, is grey `skipped`.

   It's clear what failed and that nothing else ran.

**Debugging it in Temporal** (http://localhost:8233, search for the job ID `b01754f8-1c61-4770-a013-a0ddf403e98e`; it's also the workflow ID)

1. **Run header:** status `Failed`, 2.1 s, task queue `media-processing`, 41 events. **Input** `{"jobId":"…"}`, **Result**: the failure.
2. **Timeline:** the run's bar is red. `markRunning`, then `promoteSource`, then `probeMedia` (failed, in red), then three bookkeeping activities: `markStepFailed`, `markStepsSkipped` and `markFailed`.
3. **Event history:** open event 19, `ActivityTaskFailed` for `probeMedia`:
   - `message`: `Unsupported media: no audio or video stream found`;
   - `type`: `UnsupportedMedia`;
   - `nonRetryable: true`, `retryState: NON_RETRYABLE_FAILURE`.

   It failed once, on attempt 1, though the retry policy allows 5. The activity marked the error non-retryable on purpose: no retry can turn a text file into a video. A network error would have shown attempts 2, 3, … with backoff between them (see **Pending Activities** while it's retrying).

4. **The workflow's own failure** (event 41, `WorkflowExecutionFailed`): `probe: Unsupported media: …` with type `StepFailed`. The workflow recorded the step and the job in Postgres first (events 23 to 35), then failed the run with the same message. Temporal's status and the app's status agree, and the reconciler can read the message.
5. **What on-call would ask next:**
   - Is it one file or many? The Workflows list filtered by `ExecutionStatus = 'Failed'` and a time range. To filter by the failing step, use `FailedStep = 'probe'` ([Find a job](./temporal-ui-tour.md#find-a-job)). This run is from before that was added, so it isn't listed.
   - Is it a bug or bad input? The failure `type` answers that: `UnsupportedMedia` is the user's file, while a `TypeError` or a timeout would be ours.
   - Would a retry help? No: **Reset** replays from an earlier event on the same input, and the input is the same bad file. Reset is for runs that failed because of a bug that's since been fixed.

**Works well**

- The failure is visible in three places that agree: the jobs list, the job page and Temporal.
- Non-retryable errors fail fast (2 s) instead of retrying 5 times with backoff.
- The skipped steps make clear nothing else was attempted.

**Issues**

- **UX-7: a failed job is a dead end.** No "Upload another file" link or button, and no way to remove the failed job from the list. The user has to work out on their own that the fix is a different file.
- **UX-8: the error message uses the internal step name.** It starts `probe:` while the graph calls the step "Read metadata". It should match the label, or drop the prefix on the job page, where the graph already shows the step.
- **UX-9: bad files are only caught after upload.** The form checks the type the browser guesses from the extension. Here that cost 38 bytes and 2 seconds; with a 500 MB file that isn't media, the user waits for the whole upload first. _Idea:_ check the file's first bytes (the container signature) before uploading.
- **UX-10: the jobs table scrolls sideways** in a narrow window, cutting off "Finished". Seen with the browser pane at about 1000 px wide.

### 3. A worker that dies mid-job (2026-12-23)

Uploaded a generated 60 s, 1920x1080 clip (7.8 MB) and killed the worker process (`taskkill /F`) one second into the output steps, while the preview and HLS 360p steps were fetching the source and the thumbnail was running. HLS 720p and 1080p were still queued.

| Time (UTC)           | What happened                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------- |
| 18:13:49             | Worker killed. Last heartbeats: preview 18:13:48, HLS 360p 18:13:49                      |
| 18:13:49 to 18:14:49 | Temporal still shows the activities as `Started` on the dead worker                      |
| about 18:14:50       | Both transcodes hit the 60 s heartbeat timeout and are scheduled again as attempt 2 of 3 |
| 18:14:58             | Worker restarted                                                                         |
| 18:15:01             | The new worker takes the preview (attempt 2) and a queued rendition                      |
| 18:15:27             | All transcodes and the HLS playlist are done                                             |
| 18:15:49             | The thumbnail hits its 2-minute start-to-close timeout and is retried                    |
| 18:15:51             | Thumbnail done; the job reaches `awaiting review`                                        |

**What the user sees:** the job page keeps showing `running` on the three interrupted steps, with empty progress bars. Then the steps finish as if nothing had happened.

**Debugging it in Temporal**

1. **Pending Activities** is the view that explains it: `Attempt 2 / 3`, last failure `activity Heartbeat timeout`, and the identity of the worker that had it (`36756@…`).
2. **The task queue's pollers** say why nobody picks the work up: the only poller was last seen a minute ago, and the activity backlog is 2.
3. **The history** keeps only the attempt that finished, so afterwards the crash shows up as `attempt 2` with its last failure on `ActivityTaskStarted`.

**Works well**

- The job recovered with nobody touching it. Completed steps (store source, read metadata) weren't run again.
- Heartbeats cut detection from the transcodes' 60-minute limit to 60 seconds.

**Issues**

- **UX-11: the thumbnail is the slowest step to recover.** It takes about 2 seconds to make but has no heartbeat, so Temporal can only notice the crash at the 2-minute start-to-close timeout. The transcodes were finished 22 seconds before it was even retried. _Idea:_ a start-to-close timeout nearer 30 seconds, or a heartbeat. _Where:_ `createThumbnail` in `apps/worker/src/workflows/process-job.workflow.ts`. _Fixed 2026-12-23:_ it heartbeats every 5 s with a 30 s timeout, and keeps its 2-minute limit for slow sources. Killing the worker during the thumbnail again: attempt 2 started 30 s after the kill.
- **UX-12: nothing says the job is delayed.** For over a minute the page showed `running` with no worker alive. _Idea:_ show the attempt number once a step is retried.
- **UX-13: temp folders pile up.** Each attempt's folder is removed, but its parent, `media-worker/<job id>`, never is: 405 were left on the development machine. A crash also leaves the attempt's partial files, since the retry uses a new folder. Here that was under 1 MB; with a 500 MB source it could be most of the file each time, on a disk that's shared by every transcode. _Where:_ `inWorkDir` in `apps/worker/src/activities/output.activities.ts`. _Fixed 2026-12-23:_ the job's folder goes with its last attempt, a retry removes the step's earlier leftovers, and a worker removes folders older than 2 hours when it starts (the first start removed 404).

### 4. A run stopped from outside, repaired by the reconciler (2026-12-23)

With the same job waiting for review, terminated its run with `temporal workflow terminate` (the same as **More Actions → Terminate** in the UI) at 18:16:09.

- The app kept showing `awaiting review`: a terminated workflow gets no chance to run any code, so nothing updated Postgres.
- The Schedule `reconcile-jobs-media-processing` runs every 2 minutes and checks jobs untouched for 2 minutes. Its 18:18:00 run found the job's run terminated and set the job, and its `QC review` step, to `failed` with `Processing ended unexpectedly`. That took 1 min 51 s.
- In Temporal, the evidence is in two places: the run's status `Terminated` with the reason given, and the reconcile run's result. The worker logs `Job … reconciled -> failed`.

**Works well:** Postgres and Temporal agree again without anyone stepping in, and the steps that had succeeded still say so.

**Issue**

- **UX-14: usable work is thrown away.** The preview, thumbnail and HLS stream were all made and still play on the page, but the job is `failed` and can't be reviewed. The only way forward is to upload the file again. _Idea:_ let a failed job be processed again from its stored source (this would also answer UX-7).

### 5. The database goes down during an upload (2026-12-23)

**Already down when the upload starts.** Stopped the Postgres container, then clicked **Upload**.

- `/health` stayed `200` and `/health/ready` returned `503 Database is unavailable`. That split is deliberate: the process is alive, so restarting it wouldn't help.
- The upload was refused before any of the file was sent, because the API looks up the signed-in user first. The form showed `Internal server error`.

**Goes down after the upload is accepted.** Started Postgres, uploaded the 7.8 MB clip, and stopped Postgres while the file was still going to S3.

| Time (UTC)     | What happened                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| 18:18:55       | Postgres stopped. The file finishes uploading, and the form says "Uploaded …, processing will start shortly" |
| 18:18:57       | The API receives the upload event, can't insert the job, and leaves the event on the queue                   |
| to about 18:24 | SQS delivers it again every 30 s. After 10 deliveries it goes to the dead-letter queue                       |
| 18:24:35       | Postgres is back. The upload has no job, but **Set-aside events** lists it                                   |
| 18:24:51       | **Move back for handling** clicked. The job exists and is `running` within a second                          |
| 18:25:24       | The job reaches `awaiting review`                                                                            |

**What Temporal shows:** the `reconcileJobs` runs at 18:20, 18:22 and 18:24 are `Failed`, after 3 attempts at the database query. A row of failed reconcile runs is a sign of a database outage, not of a problem with any one job.

**Works well**

- Nothing was lost: the file was in S3 and the event on a queue the whole time.
- An outage shorter than about 5 minutes needs nobody at all, because the event is still being redelivered.
- Redriving is one click, the page follows the move live, and it says that no second job will be made.

**Only failing events are set aside.** A message that isn't a valid S3 event is dropped with a warning in the API log, since trying it again can't help. An event is set aside only when handling it throws every time.

**Issues**

- **UX-15: an outage looks like a bug.** "Internal server error" doesn't tell the user that waiting will help. _Idea:_ answer `503` with "Temporarily unavailable, try again shortly" when the database can't be reached. _Where:_ `apps/api/src/common/filters/all-exceptions.filter.ts`. _Fixed 2026-12-23:_ connection failures answer `503` with "The service is temporarily unavailable, try again shortly". An error in the query itself is still a `500`.
- **UX-16: the upload's promise is never corrected.** The form says processing will start shortly, no row appears, and nothing points to the set-aside page. The user would probably upload the file again and end up with two jobs. A "waiting to start" row (the idea in UX-2) would also cover this.
- **UX-17: set-aside events are hard to recognise.** The list shows `uploads/1b708b74-…`. The file name is stored with the upload in S3.
- **UX-18: an outage looks like being signed out.** Found while checking the UX-15 fix. A reload needs a token refresh, and the web app treats any failed refresh as an ended sign-in. The session is still valid: reloading after the outage signs the user straight back in. _Idea:_ only a `401` ends the session; anything else shows an error with a retry. _Where:_ `refresh()` in `apps/web/src/auth/session.ts`.

### 6. Review a job (2026-12-23)

Uploaded `clip.mp4` and reviewed it from its job page.

1. The **Review** panel holds the HLS stream, the preview and the thumbnail, with the note and the two buttons under them, so the decision sits next to what it's about.
2. **Reject** with an empty note: "A note is required to reject" appears under the field, which gets a red outline. Nothing is sent.
3. **Approve**: within a second the panel is replaced by "Approved on …", `QC review` turns green in the graph, and the job is `succeeded`.

**Works well**

- The note error appears where the fix is, and goes away as soon as you type.
- The time a job waited for its reviewer is shown on the `QC review` step (43.7 s here).
- A job ID that doesn't exist gets its own page ("Job not found") with a link back to the list.

**Issues**

- **UX-19: the outputs reload after a decision.** The players and the thumbnail go blank and load again, losing the playback position. They're inside the review panel before the decision and outside it after, so React builds them again. _Where:_ `apps/web/src/pages/_signed-in/jobs/$jobId/index.tsx`.
- **UX-20: "Failed to fetch" when the API can't be reached.** Seen when the API restarted just as **Upload** was clicked. It's the browser's own wording, and it doesn't say that trying again will help (it did). The UX-15 fix covers an API that answers without its database, not one that doesn't answer at all. _Where:_ `apps/web/src/api/http.ts`.
