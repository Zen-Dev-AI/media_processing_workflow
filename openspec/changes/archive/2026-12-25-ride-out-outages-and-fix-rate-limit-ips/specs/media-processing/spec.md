## ADDED Requirements

### Requirement: Database outages only delay processing

A step SHALL NOT fail, and finished work SHALL NOT be repeated, because the database can't be reached. The step's record SHALL be brought up to date once the database is back. Runs started before the workflow recorded its steps' successes are excepted: they finish as they began.

#### Scenario: Outage when a transcode finishes

- **GIVEN** a job whose `preview` transcode finishes while the database is down
- **WHEN** the database comes back 5 minutes later
- **THEN** the `preview` step becomes `succeeded` without being transcoded again, and the job carries on

#### Scenario: Permanent failure during an outage

- **GIVEN** a job whose file is not media, probed while the database is down
- **WHEN** the database comes back
- **THEN** the job is `failed` with the error message `probe: Unsupported media: no audio or video stream found`
