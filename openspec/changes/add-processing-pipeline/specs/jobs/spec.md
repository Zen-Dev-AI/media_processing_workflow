# Spec Delta

## MODIFIED Requirements

### Requirement: Successful processing

A job whose processing completes SHALL move from `queued` to `running` when processing begins and to `succeeded` when every step succeeded or was skipped, with `startedAt` and `completedAt` recorded. Once its `probe` step succeeds, a job SHALL carry a media metadata summary of its source: container format, duration in seconds, overall bit rate, and the first video stream (codec, width, height, frame rate) and first audio stream (codec, channels, sample rate) when present.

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

### Requirement: Jobs page

The web UI SHALL provide a jobs page, for signed-in users only, that lists jobs with their status, source filename, size and a short metadata summary (duration, video resolution, codecs) and, for failed jobs, their error message. Each listed job SHALL link to its job page. The page SHALL refresh job statuses automatically without a page reload and SHALL NOT offer controls to retry, cancel or change jobs. A signed-out visitor SHALL be sent to sign in.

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

## ADDED Requirements

### Requirement: Get a job

The system SHALL return one job via `GET /jobs/:id` to signed-in users: the job's fields as in the job list, its step records (name, status, attempt, progress, start and end times, error message) in step order, and links to its outputs where they exist. An unknown or malformed id SHALL get `404 Not Found`, and a request without a valid access token SHALL get `401 Unauthorized`.

#### Scenario: Job with its steps

- **GIVEN** a succeeded job for a video file
- **WHEN** a signed-in client sends `GET /jobs/<its id>`
- **THEN** the response contains the job, its 8 step records in step order, a thumbnail link, a preview link and the address of its HLS master playlist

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

The web UI SHALL provide a page for each job, for signed-in users only, that draws the job's steps as a graph following the step order, showing for each step its status, attempt, progress while running, and error message when it failed. It SHALL show the thumbnail, a player for the preview and a player for the HLS stream when they exist, and SHALL refresh without a reload until the job is `succeeded` or `failed`.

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

At least every 5 minutes, the system SHALL find jobs still `queued` or `running` whose processing run has ended and set them to the run's outcome: `succeeded` if the run completed, `failed` with the run's error message if it failed, and `failed` with `Processing ended unexpectedly` if it was stopped or timed out. Their `running` steps SHALL become `failed` with the same message and their `pending` steps `skipped`. Jobs with no run SHALL be left unchanged.

#### Scenario: Run stopped from outside

- **GIVEN** a `running` job whose processing run is terminated from the workflow orchestrator's tools
- **WHEN** at most 5 minutes have passed
- **THEN** the job is `failed` with the error message `Processing ended unexpectedly` and `completedAt` set
- **AND** none of its steps is `pending` or `running`

#### Scenario: Status write lost after a successful run

- **GIVEN** a job whose processing run completed successfully but whose last status update was never stored
- **WHEN** at most 5 minutes have passed
- **THEN** the job is `succeeded`

#### Scenario: Run still in progress

- **GIVEN** a `running` job whose processing run is still in progress
- **WHEN** the reconciliation runs
- **THEN** the job and its steps are unchanged
