# Spec Delta

## MODIFIED Requirements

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
