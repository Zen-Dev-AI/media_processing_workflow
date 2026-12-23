## ADDED Requirements

### Requirement: Job runs can be found by job facts

Each job's workflow run SHALL carry these search attributes: `JobStatus` (Keyword), `FailedStep` (Keyword), `ReviewDecision` (Keyword), `HasVideo` (Bool), `SourceHeight` (Int) and `SourceDurationSeconds` (Double). `JobStatus` SHALL be `queued` when the run starts and SHALL change to the job's new status at every status change. The media attributes SHALL be set once the source has been probed, `FailedStep` when a step fails the job, and `ReviewDecision` when the job is reviewed.

#### Scenario: Find jobs waiting for review

- **GIVEN** one job `awaiting_review` and one `succeeded`
- **WHEN** a developer filters the Workflows list with `JobStatus = 'awaiting_review'`
- **THEN** only the first job's run is listed

#### Scenario: Find jobs that failed at one step

- **GIVEN** a job that failed because its `hls_720p` step failed
- **WHEN** a developer filters with `FailedStep = 'hls_720p'`
- **THEN** that job's run is listed, with `JobStatus` `failed`

#### Scenario: Filter by source

- **GIVEN** a job for a 1080-pixel-high video and a job for an audio-only file
- **WHEN** a developer filters with `HasVideo = true AND SourceHeight >= 1080`
- **THEN** only the video job's run is listed

#### Scenario: Reviewed job

- **GIVEN** a job that was rejected
- **WHEN** a developer opens its run
- **THEN** its `JobStatus` is `rejected` and its `ReviewDecision` is `reject`

### Requirement: Job runs are readable in the Temporal UI

Each job's run SHALL show the source's file name as its summary, and SHALL publish as its current details what it is doing (processing, or waiting for review since a given time) or how it ended. Each activity call SHALL carry a summary that names its step in the words the web app uses, such as `HLS 360p`.

#### Scenario: Waiting run

- **GIVEN** a job for `clip.mp4` that is waiting for review
- **WHEN** a developer opens its run in the Temporal UI
- **THEN** the run's summary is `clip.mp4` and its current details say it has been waiting for review since a given time

#### Scenario: Timeline

- **WHEN** a developer opens a finished run's timeline
- **THEN** each activity call is labelled with its step, such as `Thumbnail` or `HLS 360p`

### Requirement: Search attributes and summaries hold no personal data

Search attributes SHALL hold only job states, step names and media facts. User emails, names and other personal data SHALL NOT appear in search attributes, summaries or current details. The file name SHALL appear only in the run's summary, which is not searchable.

#### Scenario: Reviewed by a user

- **GIVEN** a job approved by `admin@test.com`
- **WHEN** a developer reads its run's search attributes, summary and current details
- **THEN** the email appears in none of them

### Requirement: Missing registrations stop the worker at startup

The worker SHALL check at startup that every job search attribute is registered on its namespace and accepts values of its type. When one is missing or doesn't, it SHALL stop with an error that names each such attribute and its type. A run SHALL never fail later because an attribute isn't registered.

#### Scenario: Unregistered namespace

- **GIVEN** a Temporal namespace without the `JobStatus` search attribute
- **WHEN** the worker starts
- **THEN** it exits with an error naming `JobStatus (Keyword)` as missing

#### Scenario: Local server

- **WHEN** the local Temporal server starts from `docker compose up`
- **THEN** all six attributes are registered and the worker starts

### Requirement: Runs started before the change continue unchanged

Runs started by an earlier version of the workflow SHALL continue and finish as before, without setting the new attributes or details, and SHALL NOT fail replay on the new worker.

#### Scenario: Job waiting for review during the deploy

- **GIVEN** a job that was waiting for review when the new worker was deployed
- **WHEN** a user approves it
- **THEN** its run completes `succeeded` with no replay error
