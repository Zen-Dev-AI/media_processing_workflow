# jobs Specification

## Purpose

Lets clients submit processing jobs, has each job processed by a durable workflow, and reports every job's lifecycle status and error so users can follow the outcome.

## Requirements

### Requirement: Job fails when processing cannot be started

If the system records a job but cannot start its processing, it SHALL retry the start automatically. If the start still fails after the retries run out, the system SHALL mark the job `failed` with the error message `Could not start processing`, so no job stays `queued` forever.

#### Scenario: Orchestrator briefly unavailable

- **GIVEN** the workflow orchestrator cannot be reached when an upload finishes
- **WHEN** the orchestrator becomes reachable again before the retries run out
- **THEN** the job's processing starts and the job is processed normally

#### Scenario: Orchestrator unavailable

- **GIVEN** the workflow orchestrator cannot be reached
- **WHEN** an upload finishes and every retry to start its processing fails
- **THEN** the job has status `failed` with the error message `Could not start processing`

### Requirement: Successful processing

A job whose processing completes SHALL move from `queued` to `running` when processing begins and to `succeeded` when it completes, with `startedAt` and `completedAt` recorded. A succeeded job SHALL carry a media metadata summary of its source file: the container format, the duration in seconds, the overall bit rate, and the first video stream (codec, width, height, frame rate) and first audio stream (codec, channels, sample rate) when present.

#### Scenario: Job succeeds

- **GIVEN** a job for an uploaded video file with a video and an audio stream
- **WHEN** its processing completes
- **THEN** the job's status is `succeeded`
- **AND** `startedAt` and `completedAt` are set and its error message is empty
- **AND** its metadata contains the container format, the duration, the video stream's codec, width, height and frame rate, and the audio stream's codec, channels and sample rate

#### Scenario: Audio-only file succeeds

- **GIVEN** a job for an uploaded audio file with no video stream
- **WHEN** its processing completes
- **THEN** the job's status is `succeeded`
- **AND** its metadata contains the audio stream and no video stream

### Requirement: Failed processing

A job whose processing fails after the system has stopped retrying SHALL end in status `failed` with `completedAt` set and a short, human-readable error message. The error message MUST NOT contain stack traces or internal details.

#### Scenario: Job fails

- **GIVEN** a job whose processing keeps failing, for example because its source file cannot be read
- **WHEN** its processing has failed and no retries remain
- **THEN** the job's status is `failed`
- **AND** `completedAt` is set and the error message is a single human-readable line

### Requirement: Final statuses do not change

Once a job is `succeeded` or `failed`, its status, error message and timestamps SHALL NOT change, even if the system repeats an earlier status update.

#### Scenario: Repeated status update after completion

- **GIVEN** a job with status `succeeded`
- **WHEN** a repeated "processing started" update for that job is delivered
- **THEN** the job's status remains `succeeded`

### Requirement: One processing run per job

The system SHALL process each job in exactly one workflow run, identified by the job's id, so a job can never be processed twice at once.

#### Scenario: Duplicate start for the same job

- **GIVEN** a job whose processing has already been started
- **WHEN** the system attempts to start processing for the same job id again
- **THEN** no second processing run starts

### Requirement: List jobs

The system SHALL return all jobs via `GET /jobs` to any signed-in user, newest first, each with its id, status, error message, `createdAt`, `updatedAt`, `startedAt` and `completedAt` timestamps (ISO 8601, or null when not yet set), its source file's original filename, size in bytes and content type, and its media metadata summary (null until processing succeeds). A request without a valid access token SHALL get `401 Unauthorized`.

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
- **THEN** the system responds `200 OK` with an empty list

#### Scenario: Every signed-in user sees every job

- **GIVEN** a job created from an upload by one user
- **WHEN** a different signed-in user sends `GET /jobs`
- **THEN** the response includes that job

#### Scenario: Not signed in

- **WHEN** a client sends `GET /jobs` without a valid access token
- **THEN** the system responds `401 Unauthorized` and lists no jobs

### Requirement: Unsupported media fails without retrying

A job whose source file is not readable media, or contains neither a video nor an audio stream, SHALL end in status `failed` without retrying, with the error message `Unsupported media: no audio or video stream found`.

#### Scenario: File is not media

- **GIVEN** a job whose uploaded file is declared as `video/mp4` but is not a media file
- **WHEN** its processing runs
- **THEN** the job's status is `failed` with the error message `Unsupported media: no audio or video stream found`
- **AND** processing is not retried

### Requirement: Jobs page

The web UI SHALL provide a jobs page, for signed-in users only, that lists jobs with their status, source filename, size and a short metadata summary (duration, video resolution, codecs) and, for failed jobs, their error message. The page SHALL refresh job statuses automatically without a page reload and SHALL NOT offer controls to retry, cancel or change jobs. A signed-out visitor SHALL be sent to sign in.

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

#### Scenario: Empty state

- **GIVEN** no jobs exist
- **WHEN** a signed-in user opens the jobs page
- **THEN** the page shows an empty state instead of a table

#### Scenario: Signed-out visitor

- **WHEN** a visitor who is not signed in opens the jobs page
- **THEN** the sign-in page is shown instead of any job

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
