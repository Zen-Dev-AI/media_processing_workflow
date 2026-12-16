# Spec Delta

## MODIFIED Requirements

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
