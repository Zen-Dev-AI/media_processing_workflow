# jobs Specification

## Purpose

Lets clients submit processing jobs, has each job processed by a durable workflow, and reports every job's lifecycle status and error so users can follow the outcome.

## Requirements

### Requirement: Create a job

The system SHALL accept a request to create a job, record it with status `queued`, start its processing, and respond with the created job. The request MAY include a `scenario` of `succeed` or `fail` that controls the outcome of the placeholder processing step; it defaults to `succeed`. The `scenario` field is temporary and will be replaced by real job input.

#### Scenario: Job created with default scenario

- **WHEN** a client sends `POST /jobs` with an empty body
- **THEN** the system responds `201 Created` with a job that has a new id, status `queued`, no error message, and `createdAt` set
- **AND** the job appears in the job list

#### Scenario: Job created with an explicit scenario

- **WHEN** a client sends `POST /jobs` with `{ "scenario": "fail" }`
- **THEN** the system responds `201 Created` with a job in status `queued`

#### Scenario: Invalid scenario rejected

- **WHEN** a client sends `POST /jobs` with a `scenario` other than `succeed` or `fail`
- **THEN** the system responds `400 Bad Request` with a validation error
- **AND** no job is recorded

### Requirement: Job fails when processing cannot be started

If the system records a job but cannot start its processing, it SHALL mark that job `failed` with an error message and respond with an error, so no job stays `queued` forever.

#### Scenario: Orchestrator unavailable

- **GIVEN** the workflow orchestrator cannot be reached
- **WHEN** a client sends `POST /jobs`
- **THEN** the system responds `503 Service Unavailable`
- **AND** the recorded job has status `failed` and a non-empty error message

### Requirement: Successful processing

A job whose processing completes SHALL move from `queued` to `running` when processing begins and to `succeeded` when it completes, with `startedAt` and `completedAt` recorded.

#### Scenario: Job succeeds

- **GIVEN** a job created with scenario `succeed`
- **WHEN** its processing completes
- **THEN** the job's status is `succeeded`
- **AND** `startedAt` and `completedAt` are set and its error message is empty

### Requirement: Failed processing

A job whose processing fails after the system has stopped retrying SHALL end in status `failed` with `completedAt` set and a short, human-readable error message. The error message MUST NOT contain stack traces or internal details.

#### Scenario: Job fails

- **GIVEN** a job created with scenario `fail`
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

The system SHALL return all jobs via `GET /jobs`, newest first, each with its id, status, error message, and `createdAt`, `updatedAt`, `startedAt` and `completedAt` timestamps (ISO 8601, or null when not yet set).

#### Scenario: Jobs listed newest first

- **GIVEN** two jobs created one after the other
- **WHEN** a client sends `GET /jobs`
- **THEN** the response lists both jobs, the most recently created first

#### Scenario: No jobs

- **WHEN** a client sends `GET /jobs` and no jobs exist
- **THEN** the system responds `200 OK` with an empty list

### Requirement: Read-only jobs page

The web UI SHALL provide a jobs page that lists jobs with their status and, for failed jobs, their error message. The page SHALL refresh job statuses automatically without a page reload and SHALL NOT offer controls to create, retry, cancel or change jobs.

#### Scenario: Status updates appear without reload

- **GIVEN** the jobs page is open and a job is `queued` or `running`
- **WHEN** the job reaches `succeeded`
- **THEN** the page shows `succeeded` for that job within a few seconds, without a reload

#### Scenario: Failed job shows its error

- **GIVEN** a job with status `failed`
- **WHEN** a user opens the jobs page
- **THEN** the job is shown as failed with its error message

#### Scenario: No mutating controls

- **WHEN** a user opens the jobs page
- **THEN** the page offers no control to create, retry, cancel or change a job

#### Scenario: Empty state

- **GIVEN** no jobs exist
- **WHEN** a user opens the jobs page
- **THEN** the page shows an empty state instead of a table
