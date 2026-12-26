# jobs Specification

## Purpose

Lets clients submit processing jobs, has each job processed by a durable workflow, and reports every job's lifecycle status and error so users can follow the outcome.

## Requirements

### Requirement: Job fails when processing cannot be started

If the system records a job but cannot start its processing, it SHALL retry the start automatically. If the start still fails after the retries run out, the system SHALL mark the job `failed` with the error message `Could not start processing`, so no job stays `queued` forever. If a processing run for that job starts anyway, it SHALL end without processing the job's source and without changing the job.

#### Scenario: Orchestrator briefly unavailable

- **GIVEN** the workflow orchestrator cannot be reached when an upload finishes
- **WHEN** the orchestrator becomes reachable again before the retries run out
- **THEN** the job's processing starts and the job is processed normally

#### Scenario: Orchestrator unavailable

- **GIVEN** the workflow orchestrator cannot be reached
- **WHEN** an upload finishes and every retry to start its processing fails
- **THEN** the job has status `failed` with the error message `Could not start processing`

#### Scenario: A run starts after the job was marked failed

- **GIVEN** a job marked `failed` with the error message `Could not start processing`
- **WHEN** a processing run for that job starts
- **THEN** the run ends without storing, probing or transcoding the job's source and without waiting for a review
- **AND** the job keeps status `failed` with the error message `Could not start processing`, and has no step records

### Requirement: Successful processing

A job SHALL move from `queued` to `running` when processing begins, to `awaiting_review` when its outputs are ready for review, and to `succeeded` when it is approved, with `startedAt` and `completedAt` recorded. Once its `probe` step succeeds, a job SHALL carry a media metadata summary of its source: container format, duration in seconds, overall bit rate, and the first video stream (codec, width, height, frame rate) and first audio stream (codec, channels, sample rate) when present.

#### Scenario: Job succeeds

- **GIVEN** a job for an uploaded video file with a video and an audio stream
- **WHEN** its outputs are ready and a signed-in user approves it
- **THEN** the job's status is `succeeded`
- **AND** `startedAt` and `completedAt` are set and its error message is empty
- **AND** its metadata contains the container format, the duration, the video stream's codec, width, height and frame rate, and the audio stream's codec, channels and sample rate

#### Scenario: Audio-only file succeeds

- **GIVEN** a job for an uploaded audio file with no video stream
- **WHEN** its outputs are ready and a signed-in user approves it
- **THEN** the job's status is `succeeded`
- **AND** its metadata contains the audio stream and no video stream

#### Scenario: Metadata before the job ends

- **GIVEN** a job whose `probe` step has succeeded and whose output steps are still running
- **WHEN** a signed-in client requests the job
- **THEN** the job is `running` and already carries its metadata

### Requirement: Failed processing

A job whose processing fails after the system has stopped retrying SHALL end in status `failed` with `completedAt` set and a short, human-readable error message. The error message MUST NOT contain stack traces or internal details. When a step fails, the job's error message SHALL be that step's error message prefixed with the step's name and a colon; if several steps failed, the first in step order is used. A failed job whose `probe` step succeeded SHALL keep its metadata.

#### Scenario: Job fails

- **GIVEN** a job whose processing keeps failing, for example because its source file cannot be read
- **WHEN** its processing has failed and no retries remain
- **THEN** the job's status is `failed`
- **AND** `completedAt` is set and the error message is a single human-readable line

#### Scenario: Output step fails

- **GIVEN** a job whose `preview` step fails on every attempt with the error `Transcoding failed`, while its other steps succeed
- **WHEN** the job ends
- **THEN** the job's status is `failed` with the error message `preview: Transcoding failed`
- **AND** it still carries its metadata

### Requirement: Final statuses do not change

Once a job is `succeeded`, `failed` or `rejected`, its status, error message, review and timestamps SHALL NOT change, even if the system repeats an earlier status update.

#### Scenario: Repeated status update after completion

- **GIVEN** a job with status `succeeded`
- **WHEN** a repeated "processing started" update for that job is delivered
- **THEN** the job's status remains `succeeded`

#### Scenario: Late update after a rejection

- **GIVEN** a job with status `rejected`
- **WHEN** a repeated "outputs ready for review" update for that job is delivered
- **THEN** the job's status remains `rejected`

### Requirement: One processing run per job

The system SHALL process each job in exactly one workflow run, identified by the job's id, so a job can never be processed twice at once.

#### Scenario: Duplicate start for the same job

- **GIVEN** a job whose processing has already been started
- **WHEN** the system attempts to start processing for the same job id again
- **THEN** no second processing run starts

### Requirement: List jobs

The system SHALL return jobs via `GET /jobs` to any signed-in user, newest first. Each job comes with its id, status, error message, `createdAt`, `updatedAt`, `startedAt` and `completedAt` timestamps (ISO 8601, or null when not yet set), its source file's original filename, size in bytes and content type, its media metadata summary (null until probed), and its review decision (null until reviewed). A request without a valid access token SHALL get `401 Unauthorized`.

#### Scenario: Jobs listed newest first

- **GIVEN** two jobs created one after the other
- **WHEN** a signed-in client sends `GET /jobs`
- **THEN** the response lists both jobs, the most recently created first

#### Scenario: Job includes its source file

- **GIVEN** a job created from an upload of `clip.mp4`
- **WHEN** a signed-in client sends `GET /jobs`
- **THEN** the job includes filename `clip.mp4`, the file's size in bytes and its content type

#### Scenario: No jobs

- **WHEN** a signed-in client sends `GET /jobs` and no jobs exist
- **THEN** the system responds `200 OK` with an empty list and a `null` `nextCursor`

#### Scenario: Every signed-in user sees every job

- **GIVEN** a job created from an upload by one user
- **WHEN** a different signed-in user sends `GET /jobs`
- **THEN** the response includes that job

#### Scenario: Not signed in

- **WHEN** a client sends `GET /jobs` without a valid access token
- **THEN** the system responds `401 Unauthorized` and lists no jobs

#### Scenario: Reviewed job

- **GIVEN** a job that was rejected with the note `Audio out of sync`
- **WHEN** a signed-in client sends `GET /jobs`
- **THEN** the job has status `rejected` and its review shows the decision `reject`, the note and when it was made

### Requirement: Unsupported media fails without retrying

A job whose source file is not readable media, or contains neither a video nor an audio stream, SHALL end in status `failed` without retrying, with the error message `probe: Unsupported media: no audio or video stream found`.

#### Scenario: File is not media

- **GIVEN** a job whose uploaded file is declared as `video/mp4` but is not a media file
- **WHEN** its processing runs
- **THEN** the job's status is `failed` with the error message `probe: Unsupported media: no audio or video stream found`
- **AND** processing is not retried

### Requirement: Jobs page

The web UI SHALL provide a jobs page, for signed-in users only, listing jobs newest first with their status, source filename, size, a short metadata summary (duration, video resolution, codecs) and, for failed jobs, their error message. Each job SHALL link to its job page, and the page SHALL offer to load more while older jobs remain. It SHALL refresh statuses without a reload and SHALL NOT offer controls to retry, cancel or change jobs. A signed-out visitor SHALL be sent to sign in.

#### Scenario: Status updates appear without reload

- **GIVEN** a signed-in user has the jobs page open and a job is `queued` or `running`
- **WHEN** the job reaches `succeeded`
- **THEN** the page shows `succeeded` for that job and its metadata summary within a few seconds, without a reload

#### Scenario: Failed job shows its error

- **GIVEN** a job with status `failed`
- **WHEN** a signed-in user opens the jobs page
- **THEN** the job is shown as failed with its error message

#### Scenario: No controls to change jobs

- **WHEN** a signed-in user opens the jobs page
- **THEN** the page offers no control to retry, cancel or change a job
- **AND** the only link in each job's row leads to that job's page

#### Scenario: Open a job's page

- **GIVEN** a signed-in user on the jobs page with a job listed
- **WHEN** the user follows the job's link
- **THEN** that job's page opens

#### Scenario: Empty state

- **GIVEN** no jobs exist
- **WHEN** a signed-in user opens the jobs page
- **THEN** the page shows an empty state instead of a table

#### Scenario: Signed-out visitor

- **WHEN** a visitor who is not signed in opens the jobs page
- **THEN** the sign-in page is shown instead of any job

#### Scenario: Load more jobs

- **GIVEN** more jobs exist than the first page holds
- **WHEN** a signed-in user opens the jobs page and chooses to load more
- **THEN** the next older jobs appear below the ones already shown
- **AND** the offer to load more disappears once the oldest job is shown

### Requirement: Upload form

The jobs page SHALL offer signed-in users a form for uploading one audio or video file. Before uploading, the form SHALL reject a file that is not audio or video or is larger than the maximum size, with a message and without uploading. While uploading it SHALL show that the upload is in progress, and when the upload finishes it SHALL show that processing is starting.

#### Scenario: Successful upload

- **GIVEN** a signed-in user on the jobs page
- **WHEN** the user picks an audio or video file within the size limit and submits the form
- **THEN** the form shows that the upload is in progress and then that processing is starting
- **AND** the new job appears in the list without a reload and reaches its final status

#### Scenario: File type rejected in the browser

- **GIVEN** a signed-in user on the jobs page
- **WHEN** the user picks a file that is not audio or video
- **THEN** the form shows that only audio and video files are accepted
- **AND** nothing is uploaded

#### Scenario: Upload fails

- **GIVEN** the upload request or the upload itself fails
- **WHEN** a signed-in user submits the form
- **THEN** the form shows a short error message and the user can try again

### Requirement: Jobs wait for review

A job whose outputs are ready SHALL be `awaiting_review` until a signed-in user approves or rejects it, with no time limit. A job whose output steps did not all succeed SHALL NOT wait for review; it fails as described in "Failed processing".

#### Scenario: Outputs ready

- **GIVEN** a job for a video file whose output steps all succeeded or were skipped
- **WHEN** its last output step ends
- **THEN** the job's status is `awaiting_review` and `completedAt` is not set

#### Scenario: Output step failed

- **GIVEN** a job whose `thumbnail` step failed
- **WHEN** its other output steps end
- **THEN** the job is `failed` and never `awaiting_review`

### Requirement: Review a job

The system SHALL accept a review decision via `POST /jobs/:id/review` from signed-in users: `approve`, or `reject` with a note of 1 to 1000 characters. It SHALL record the decision, the note and when it was made, and answer `200 OK` with the job. A new decision for a job that is not `awaiting_review` SHALL get `409 Conflict`, a rejection without a note `400 Bad Request`, an unknown job `404 Not Found`, and a request without a valid access token `401 Unauthorized`.

#### Scenario: Approve

- **GIVEN** a job that is `awaiting_review`
- **WHEN** a signed-in client sends `POST /jobs/<its id>/review` with decision `approve`
- **THEN** the system responds `200 OK` with the job `succeeded`, `completedAt` set and the approval recorded

#### Scenario: Reject with a note

- **GIVEN** a job that is `awaiting_review`
- **WHEN** a signed-in client sends decision `reject` with the note `Audio out of sync`
- **THEN** the system responds `200 OK` with the job `rejected`, `completedAt` set and the note recorded

#### Scenario: Reject without a note

- **GIVEN** a job that is `awaiting_review`
- **WHEN** a signed-in client sends decision `reject` with no note
- **THEN** the system responds `400 Bad Request` and the job is still `awaiting_review`

#### Scenario: Not awaiting review

- **GIVEN** a job that is `running`, or one that was already approved
- **WHEN** a signed-in client sends a review decision for it that differs from the recorded one
- **THEN** the system responds `409 Conflict` and the job is unchanged

#### Scenario: Not signed in

- **WHEN** a client sends `POST /jobs/<an id>/review` without a valid access token
- **THEN** the system responds `401 Unauthorized`

### Requirement: Rejected jobs

A rejected job SHALL end in status `rejected` with `completedAt` set, its review note, and an empty error message. Its outputs SHALL stay available.

#### Scenario: Outputs after rejection

- **GIVEN** a job that was rejected
- **WHEN** a signed-in client requests it
- **THEN** its status is `rejected` and its thumbnail, preview and HLS stream are still available

### Requirement: Get a job

The system SHALL return one job via `GET /jobs/:id` to signed-in users: the job's fields as in the job list, its step records (name, status, attempt, progress, start and end times, error message) in step order, and links to its outputs where they exist, including a link to its captions with their language. An unknown or malformed id SHALL get `404 Not Found`, and a request without a valid access token SHALL get `401 Unauthorized`.

#### Scenario: Job with its steps

- **GIVEN** a succeeded job for a video file
- **WHEN** a signed-in client sends `GET /jobs/<its id>`
- **THEN** the response contains the job, its 10 step records in step order, a thumbnail link, a preview link, the address of its HLS master playlist, and a captions link with the captions' language

#### Scenario: Unknown job

- **WHEN** a signed-in client sends `GET /jobs/<an id no job has>`
- **THEN** the system responds `404 Not Found`

#### Scenario: Not signed in

- **WHEN** a client sends `GET /jobs/<an id>` without a valid access token
- **THEN** the system responds `401 Unauthorized`

#### Scenario: Job processed before steps existed

- **GIVEN** a job that was processed before step records were introduced
- **WHEN** a signed-in client requests it
- **THEN** the response contains the job with an empty list of steps and no output links

### Requirement: Job page

The web UI SHALL provide a page for each job, for signed-in users only, that draws the job's steps as a graph following the step order, showing for each step its status, attempt, progress while running, and error message when it failed. It SHALL show the thumbnail, a player for the preview and a player for the HLS stream when they exist, and SHALL refresh without a reload until the job is `succeeded`, `failed` or `rejected`.

#### Scenario: Steps shown as a graph

- **GIVEN** a running job for a video file
- **WHEN** a signed-in user opens its page
- **THEN** the page shows each step connected to the steps it follows, with each step's status
- **AND** as steps finish, their statuses change on the page without a reload

#### Scenario: Failed step shows its error

- **GIVEN** a job whose `thumbnail` step failed
- **WHEN** a signed-in user opens its page
- **THEN** the `thumbnail` step is shown as failed with its error message

#### Scenario: Watch the outputs

- **GIVEN** a succeeded job for a video file
- **WHEN** a signed-in user opens its page
- **THEN** the page shows the thumbnail, plays the preview, and plays the HLS stream

#### Scenario: Review from the job page

- **GIVEN** a job that is `awaiting_review`
- **WHEN** a signed-in user opens its page, watches the stream and approves it
- **THEN** the page shows the job as `succeeded` with the approval and when it was made

#### Scenario: Reject needs a note

- **GIVEN** a job that is `awaiting_review`
- **WHEN** a signed-in user tries to reject it without writing a note
- **THEN** the page asks for a note and nothing is submitted

#### Scenario: Unknown job

- **WHEN** a signed-in user opens the page of a job that does not exist
- **THEN** the page says the job was not found

#### Scenario: Job processed before steps existed

- **GIVEN** a job that was processed before step records were introduced
- **WHEN** a signed-in user opens its page
- **THEN** the page shows the job and says it has no step details

#### Scenario: Signed-out visitor

- **WHEN** a visitor who is not signed in opens a job's page
- **THEN** the sign-in page is shown, and after signing in the user returns to that job's page

### Requirement: Jobs whose processing run ended are reconciled

At least every 5 minutes, the system SHALL find jobs still `queued`, `running` or `awaiting_review` whose processing run has ended and set them to the run's outcome: `succeeded` or `rejected` as the completed run reports, `failed` with the run's error message if it failed, and `failed` with `Processing ended unexpectedly` if it was stopped or timed out. Their `running` steps SHALL become `failed` with the same message and their `pending` steps `skipped`. Jobs with no run SHALL be left unchanged.

#### Scenario: Run stopped from outside

- **GIVEN** a `running` job whose processing run is terminated from the workflow orchestrator's tools
- **WHEN** at most 5 minutes have passed
- **THEN** the job is `failed` with the error message `Processing ended unexpectedly` and `completedAt` set
- **AND** none of its steps is `pending` or `running`

#### Scenario: Status write lost after a successful run

- **GIVEN** a job whose processing run completed successfully but whose last status update was never stored
- **WHEN** at most 5 minutes have passed
- **THEN** the job is `succeeded`

#### Scenario: Job waiting for review

- **GIVEN** a job that has been `awaiting_review` for a day
- **WHEN** the reconciliation runs
- **THEN** the job and its steps are unchanged

#### Scenario: Run still in progress

- **GIVEN** a `running` job whose processing run is still in progress
- **WHEN** the reconciliation runs
- **THEN** the job and its steps are unchanged

### Requirement: Jobs are listed one page at a time

`GET /jobs` SHALL return one page at a time: at most `limit` jobs (default 50, at most 100), continuing after the job named by `cursor`, with `nextCursor` to request the next page, or `null` on the last page. A request with an invalid `limit` or `cursor` SHALL get `400 Bad Request`.

#### Scenario: Paging through jobs

- **GIVEN** three jobs
- **WHEN** a signed-in client sends `GET /jobs?limit=2`, then `GET /jobs?limit=2&cursor=<nextCursor>`
- **THEN** the first response lists the two newest jobs with a `nextCursor`
- **AND** the second lists the oldest job with a `null` `nextCursor`

#### Scenario: A new job between pages

- **GIVEN** a client has read the first page of jobs
- **WHEN** a new job is created and the client requests the next page with its `nextCursor`
- **THEN** the next page continues after the last job it already has, with no job repeated or skipped

#### Scenario: Invalid page request

- **WHEN** a signed-in client sends `GET /jobs?limit=0`, `GET /jobs?limit=101` or a `cursor` that is not a job id
- **THEN** the system responds `400 Bad Request`

### Requirement: Waiting jobs don't hold up reconciliation

Jobs whose processing run is still going, however many there are and however long they wait, SHALL NOT delay the reconciliation of other jobs.

#### Scenario: Many jobs waiting for review

- **GIVEN** 150 jobs have been `awaiting_review` for a day
- **AND** a `running` job whose processing run was terminated
- **WHEN** at most 5 minutes have passed
- **THEN** that job is `failed` with the error message `Processing ended unexpectedly`
- **AND** the jobs waiting for review are unchanged

### Requirement: Reviews that are not recorded at once

A decision that was accepted but is not recorded within a few seconds SHALL get `202 Accepted` with the job, and SHALL still be recorded. When its acceptance cannot be confirmed in time, the answer SHALL be `503 Service Unavailable` with a message that it may still go through and is safe to send again. The same decision, note and reviewer sent again SHALL be recorded once and SHALL NOT be refused because of the first one.

#### Scenario: Accepted while it cannot be saved yet

- **GIVEN** a job that is `awaiting_review`, and a database that rejects writes
- **WHEN** a signed-in client approves it
- **THEN** the system responds `202 Accepted` with the job still `awaiting_review`
- **AND** the job becomes `succeeded` once the database accepts writes again

#### Scenario: Same decision again

- **GIVEN** a decision that was accepted, whether or not it is recorded yet
- **WHEN** the same reviewer sends the same decision and note again
- **THEN** the system responds as it does for the first one, and the decision is recorded once

#### Scenario: Different decision after one was accepted

- **GIVEN** an approval that was accepted but is not recorded yet
- **WHEN** a signed-in client rejects the job with a note
- **THEN** the system responds `409 Conflict` and the approval stands

#### Scenario: Processing does not answer

- **GIVEN** a job that is `awaiting_review` while no worker is running
- **WHEN** a signed-in client approves it
- **THEN** the system responds `503 Service Unavailable`, saying the decision may still go through and is safe to send again

### Requirement: Decision being saved on the job page

While an accepted decision is not recorded yet, the job page SHALL say that it was received and is being saved, and SHALL NOT offer to decide again until the page is reloaded.

#### Scenario: Decision still being saved

- **GIVEN** a job that is `awaiting_review`
- **WHEN** a signed-in user approves it and the decision is accepted but not recorded yet
- **THEN** the page says the decision was received and is being saved, with the review buttons off
- **AND** it shows the job as `succeeded` once the decision is recorded, without a reload

### Requirement: Only accepted media formats are read

A job whose source file is not in an accepted audio or video container format, such as a playlist, SHALL end in status `failed` without retrying, with the error message `probe: Unsupported media: this file format is not accepted`. The system SHALL NOT read any file or address that such a file names.

#### Scenario: Uploaded playlist

- **GIVEN** a job whose uploaded file is an HLS playlist naming a media file at another address
- **WHEN** its processing runs
- **THEN** the job's status is `failed` with the error message `probe: Unsupported media: this file format is not accepted`
- **AND** the address named in the playlist is never requested

#### Scenario: Common formats

- **WHEN** a user uploads a playable MP4, MOV, WebM, MKV, MP3, WAV, M4A, FLAC or Ogg file
- **THEN** its format is accepted and the job is processed
