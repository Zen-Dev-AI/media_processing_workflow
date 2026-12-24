# 13. One upload, traced

One video, from choosing the file to playing the approved result, through every file it touches. Keep the code open beside this page. Better still, run the app, upload `test-fixtures/media/clip.mp4` and follow along in the browser's network panel and the Temporal UI.

Each stop names the file to open and what to look for. The README in that folder explains the rest.

## 1. The upload

| #   | Where   | File                                                                                                                                         | What happens                                                                                             |
| --- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | Browser | [`upload-form.tsx`](../apps/web/src/pages/_signed-in/jobs/components/upload-form.tsx)                                                        | Checks the file's type and size, then asks for permission to upload                                      |
| 2   | Browser | [`api/uploads.ts`](../apps/web/src/api/uploads.ts), [`api/client.ts`](../apps/web/src/api/client.ts)                                         | Sends `POST /uploads` with the access token                                                              |
| 3   | API     | [`uploads.controller.ts`](../apps/api/src/uploads/uploads.controller.ts), [`uploads.service.ts`](../apps/api/src/uploads/uploads.service.ts) | Validates the request against the shared contract and invents the job's ID. Nothing is saved             |
| 4   | API     | [`s3-upload-storage.ts`](../apps/api/src/storage/s3-upload-storage.ts)                                                                       | Signs a form that allows one file, at `uploads/<jobId>`, for 15 minutes                                  |
| 5   | Browser | [`api/uploads.ts`](../apps/web/src/api/uploads.ts)                                                                                           | Posts the file straight to S3. The page says processing will start shortly, because there's still no job |

That ID is now the thread to follow. It will be the job's primary key, its workflow ID, its folder in S3 and its URL.

## 2. From file to job

| #   | Where | File                                                                                 | What happens                                                                               |
| --- | ----- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| 6   | AWS   | [`upload-ingestion.ts`](../infra/lib/constructs/upload-ingestion.ts)                 | S3 announces the new object on an SQS queue                                                |
| 7   | API   | [`sqs-upload-event-source.ts`](../apps/api/src/ingestion/sqs-upload-event-source.ts) | Long-polls the queue and hands the message over                                            |
| 8   | API   | [`ingestion.service.ts`](../apps/api/src/ingestion/ingestion.service.ts)             | Reads the job ID from the object's key, checks the upload exists, inserts the job `queued` |
| 9   | API   | [`job-workflow.starter.ts`](../apps/api/src/jobs/job-workflow.starter.ts)            | Starts the workflow run, then the message is deleted                                       |

## 3. Processing

| #   | Where    | File                                                                                                                                                                              | What happens                                                                                          |
| --- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 10  | Workflow | [`process-job.workflow.ts`](../apps/worker/src/workflows/process-job.workflow.ts)                                                                                                 | Decides everything that follows. It does no I/O itself                                                |
| 11  | Activity | [`job-status.activities.ts`](../apps/worker/src/activities/job-status.activities.ts)                                                                                              | Moves the job to `running` and inserts its ten steps                                                  |
| 12  | Activity | [`media.activities.ts`](../apps/worker/src/activities/media.activities.ts), [`s3-media-storage.ts`](../apps/worker/src/storage/s3-media-storage.ts)                               | `promote`: copies the file to the media bucket, then deletes the upload                               |
| 13  | Activity | [`ffprobe-media-probe.ts`](../apps/worker/src/probe/ffprobe-media-probe.ts)                                                                                                       | `probe`: finds out what the file really is                                                            |
| 14  | Workflow | [`plan.ts`](../apps/worker/src/workflows/plan.ts)                                                                                                                                 | Chooses the outputs. `clip.mp4` is 240 pixels tall, so 720p and 1080p are skipped                     |
| 15  | Activity | [`output.activities.ts`](../apps/worker/src/activities/output.activities.ts), [`ffmpeg-media-transcoder.ts`](../apps/worker/src/transcode/ffmpeg-media-transcoder.ts)             | Makes the thumbnail, preview and renditions side by side, then the master playlist                    |
| 16  | Activity | [`captions.activities.ts`](../apps/worker/src/activities/captions.activities.ts), [`analysis-events.consumer.ts`](../apps/worker/src/analysis-events/analysis-events.consumer.ts) | Starts Amazon Transcribe on the preview. The run sleeps until the event says it's done                |
| 17  | Both     | [`step-recorder.ts`](../apps/worker/src/steps/step-recorder.ts), [`step-writes.ts`](../apps/worker/src/steps/step-writes.ts)                                                      | Around each step: the activity records the attempt, the workflow records the success                  |
| 18  | Workflow | [`process-job.workflow.ts`](../apps/worker/src/workflows/process-job.workflow.ts)                                                                                                 | Every output has ended, so the job becomes `awaiting_review` and the run waits, for days if it has to |

## 4. Meanwhile, on the page

Every write in part 3 takes this path, usually in under half a second:

| #   | Where    | File                                                                                                                                                               | What happens                                                          |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| 19  | Postgres | [`0007_harden_for_growth.sql`](../packages/db/drizzle/0007_harden_for_growth.sql)                                                                                  | A trigger sends `job:<id>` or `steps:<id>` when the write commits     |
| 20  | API      | [`postgres-job-change-feed.ts`](../apps/api/src/job-events/postgres-job-change-feed.ts), [`job-event-streams.ts`](../apps/api/src/job-events/job-event-streams.ts) | Hears it, batches for 250 ms, and writes to every open stream         |
| 21  | Browser  | [`api/job-events.ts`](../apps/web/src/api/job-events.ts), [`job-invalidator.ts`](../apps/web/src/pages/_signed-in/jobs/lib/job-invalidator.ts)                     | Marks the cached job as out of date, so the page fetches it again     |
| 22  | API      | [`jobs.service.ts`](../apps/api/src/jobs/jobs.service.ts)                                                                                                          | Answers from Postgres, with fresh signed links for outputs that exist |

## 5. Review and playback

| #   | Where    | File                                                                                                                                                                      | What happens                                                                                     |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 23  | Browser  | [`hls-player.tsx`](../apps/web/src/pages/_signed-in/jobs/$jobId/components/hls-player.tsx), [`hls-auth.ts`](../apps/web/src/pages/_signed-in/jobs/$jobId/lib/hls-auth.ts) | Loads the playlists from the API with the token                                                  |
| 24  | API      | [`hls-playlists.service.ts`](../apps/api/src/jobs/hls-playlists.service.ts)                                                                                               | Replaces each segment line with a signed link. The segments then come from S3, without the token |
| 25  | Browser  | [`review-panel.tsx`](../apps/web/src/pages/_signed-in/jobs/$jobId/components/review-panel.tsx)                                                                            | Sends `POST /jobs/:id/review` with "approve"                                                     |
| 26  | API      | [`job-reviewer.ts`](../apps/api/src/jobs/job-reviewer.ts)                                                                                                                 | Sends the decision to the waiting run and waits for its answer                                   |
| 27  | Workflow | [`review-gate.ts`](../apps/worker/src/workflows/review-gate.ts), [`process-job.workflow.ts`](../apps/worker/src/workflows/process-job.workflow.ts)                        | Accepts the decision, records it in Postgres, and ends the run                                   |

The job is `succeeded`. The same video still plays: approval changes the job's status, and nothing about its files.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>The worker is stopped before you upload. Which is the last stop that still happens?</strong></summary>

Stop 9. The API creates the job and starts the run, and Temporal keeps the run until a worker asks for work. The job stays `queued`. Start the worker and it carries on from stop 10.

</details>

<details>
<summary><strong>The API is stopped right after the file reaches S3. Is the upload lost?</strong></summary>

No. The event waits in SQS. When the API is back, stop 7 picks it up and the job appears.

</details>

<details>
<summary><strong>Which stops hold the video's bytes, and which never do?</strong></summary>

The browser, S3 and the worker do. The API, Postgres, Temporal and SQS never do: they pass around the job's ID and small facts about it.

</details>
