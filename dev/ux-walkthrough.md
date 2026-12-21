# UX walkthrough

Findings from walking through the app locally (`pnpm dev`, the `dev` AWS stage, signed in as the development user). Each flow lists what works and what doesn't. Issues get an ID so they can be referenced from a fix or an OpenSpec change.

Status: `open` (found, not decided), `planned` (a change will fix it), `fixed`, `won't fix` (with the reason).

## Summary

| ID    | Flow       | Issue                                                                                            | Severity | Status |
| ----- | ---------- | ------------------------------------------------------------------------------------------------ | -------- | ------ |
| UX-1  | Upload     | Success message stays after the job is already processed                                         | Low      | open   |
| UX-2  | Upload     | List says "No jobs yet" until the upload event arrives                                           | Medium   | open   |
| UX-3  | Upload     | No upload progress or cancel for large files                                                     | Medium   | open   |
| UX-4  | Upload     | "awaiting review" rows have no call to action                                                    | Medium   | open   |
| UX-5  | Global     | Template branding: "Starter" header, "Monorepo Starter" tab title, starter hero on the home page | Low      | open   |
| UX-6  | Upload     | Unstyled native file input, no drag-and-drop                                                     | Low      | open   |
| UX-7  | Failed job | A failed job offers no next step (upload again, remove)                                          | Medium   | open   |
| UX-8  | Failed job | The error names the internal step (`probe:`), not the label shown ("Read metadata")              | Low      | open   |
| UX-9  | Upload     | A file with a media extension but no media is only caught after upload                           | Low      | open   |
| UX-10 | Jobs list  | The table scrolls sideways in a narrow window; "Finished" is cut off                             | Low      | open   |

Severity: **High** blocks or misleads the user; **Medium** slows them down or leaves them unsure what happened; **Low** is polish.

## Flows

**Next (planned 2026-12-22, locally):** the remaining failure flows.

- A worker that dies mid-transcode, to show the retry path.
- A stuck job repaired by the reconciler.
- A bad upload event, set aside and then redriven.
- A dependency that's down.

Bad input is flow 2.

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
   - Is it one file or many? The Workflows list filtered by `ExecutionStatus = 'Failed'` and a time range. Filtering by the failing step needs the `FailedStep` search attribute (`openspec/changes/add-workflow-search-attributes`).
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
