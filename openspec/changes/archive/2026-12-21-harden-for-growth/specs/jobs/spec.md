# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
