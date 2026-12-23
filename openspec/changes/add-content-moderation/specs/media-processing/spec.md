## MODIFIED Requirements

### Requirement: Processing steps

Every job SHALL run the same steps in this order: `promote`, then `probe`, then the output steps `thumbnail`, `preview`, `hls_360p`, `hls_720p` and `hls_1080p` side by side, then `hls_playlist` once every `hls_*` rendition step has ended, then `captions` and `moderation` side by side once `preview` has ended, and last `qc_review` once `thumbnail`, `preview`, `hls_playlist`, `captions` and `moderation` have ended. A step SHALL start only after every step it follows has ended.

#### Scenario: Output steps run side by side

- **GIVEN** a job for a video file
- **WHEN** `probe` succeeds
- **THEN** `thumbnail`, `preview` and the HLS rendition steps can all be running at the same time
- **AND** `hls_playlist` starts only after every HLS rendition step has succeeded, failed or been skipped

#### Scenario: Output steps wait for probe

- **GIVEN** a job whose `probe` step fails
- **WHEN** the job ends
- **THEN** no output step has run, and each of them is recorded as `skipped`

#### Scenario: Captions follow the preview

- **GIVEN** a job for a video file with audio
- **WHEN** its `preview` step succeeds
- **THEN** its `captions` step starts, while HLS steps may still be running
- **AND** `qc_review` starts only after `captions` has ended

#### Scenario: Analysis steps follow the preview

- **GIVEN** a job for a video file with audio
- **WHEN** its `preview` step succeeds
- **THEN** its `captions` and `moderation` steps start, while HLS steps may still be running
- **AND** `qc_review` starts only after both have ended

### Requirement: Step records

Each job SHALL have one record per step, created when processing begins, with the step's status (`pending`, `running`, `succeeded`, `failed` or `skipped`), its current attempt number, the time it started and ended, and the error message of its last failed attempt. The error message SHALL be a single human-readable line without stack traces.

#### Scenario: Records created when processing begins

- **WHEN** a job's processing begins
- **THEN** the job has a record for each of its 11 steps, each `pending`

#### Scenario: Step retried after an error

- **GIVEN** a step whose first attempt fails with an error that retrying can fix
- **WHEN** the step is attempted again
- **THEN** its record is `running` with attempt 2 and still shows the first attempt's error message
- **AND** once the second attempt succeeds the record is `succeeded` with no error message

### Requirement: QC review step

The `qc_review` step SHALL run only when every output step that was not skipped succeeded; otherwise it SHALL be `skipped`. While it runs it SHALL wait, without a time limit, for a person to approve or reject the job's outputs. An approval SHALL make it `succeeded`; a rejection SHALL make it `failed` with the error message `Rejected: ` followed by the reviewer's note.

#### Scenario: Waiting for review

- **GIVEN** a job whose output steps all succeeded or were skipped
- **WHEN** its `hls_playlist`, `captions` and `moderation` steps have ended
- **THEN** its `qc_review` step is `running` and stays so until a decision is made

#### Scenario: Approved

- **GIVEN** a job whose `qc_review` step is waiting
- **WHEN** a signed-in user approves it
- **THEN** the `qc_review` step is `succeeded`

#### Scenario: Rejected

- **GIVEN** a job whose `qc_review` step is waiting
- **WHEN** a signed-in user rejects it with the note `Audio out of sync`
- **THEN** the `qc_review` step is `failed` with the error message `Rejected: Audio out of sync`

#### Scenario: Nothing to review

- **GIVEN** a job whose `preview` step failed
- **WHEN** the job ends
- **THEN** its `qc_review` step is `skipped`
