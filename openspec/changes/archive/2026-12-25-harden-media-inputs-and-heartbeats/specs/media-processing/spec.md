## ADDED Requirements

### Requirement: Long steps run for as long as they advance

An attempt of the `preview` or an HLS rendition step SHALL NOT be ended as stalled while it is receiving its source, transcoding or storing its output, whether or not the source's duration is known. An attempt that stops advancing for 60 seconds SHALL be ended and retried.

#### Scenario: Source with no known duration

- **GIVEN** a job for a browser-recorded WebM file that has no duration and takes 3 minutes to transcode
- **WHEN** its `preview` step runs
- **THEN** the step succeeds on its first attempt

#### Scenario: Slow upload

- **GIVEN** a transcode whose output takes 2 minutes to store
- **WHEN** the output is being stored
- **THEN** the step succeeds on the same attempt, without transcoding again

#### Scenario: Stalled transcode

- **GIVEN** a transcode that is running but has stopped advancing
- **WHEN** 60 seconds have passed
- **THEN** the attempt is ended and the step is retried
