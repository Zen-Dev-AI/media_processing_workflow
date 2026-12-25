## ADDED Requirements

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

## MODIFIED Requirements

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
