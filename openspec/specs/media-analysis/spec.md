# media-analysis Specification

## Purpose

Defines what managed analysis services add to a job's media, starting with captions: when an analysis step runs or is skipped, how it waits for the service to report back, why its failure never fails the job, and how the results reach the job page.

## Requirements

### Requirement: Captions

The `captions` step SHALL turn the speech in a job's preview into WebVTT subtitles in the detected language, using automatic language identification, and store them with the job's outputs. It SHALL be `skipped` when the source has no audio, when the source is longer than 1 hour, or when captions are turned off for the stage.

#### Scenario: Video with speech

- **GIVEN** a job for a video file with spoken English
- **WHEN** its `captions` step succeeds
- **THEN** the job has WebVTT subtitles with timed cues of the spoken words
- **AND** the job records the detected language as English

#### Scenario: Audio-only file

- **GIVEN** a job for an audio-only file with speech
- **WHEN** the job ends
- **THEN** its `captions` step succeeded and the job has subtitles

#### Scenario: No audio

- **GIVEN** a job for a video file with no audio stream
- **WHEN** the job ends
- **THEN** its `captions` step is `skipped`

#### Scenario: Captions turned off

- **GIVEN** a stage with captions turned off
- **WHEN** a job ends there
- **THEN** its `captions` step is `skipped` and no transcription was requested

### Requirement: Analysis steps finish when the service reports back

An analysis step SHALL start a job in the managed service and then wait for the service's completion event without holding a worker. When no event arrives within 10 minutes, it SHALL ask the service for the job's state, and keep doing so every 10 minutes. It SHALL fail with the error message `Timed out` when the service job hasn't finished 1 hour after it started. An event for a job of another stage SHALL NOT affect this stage's jobs.

#### Scenario: Completion event

- **GIVEN** a job whose `captions` step is waiting for Transcribe
- **WHEN** Transcribe reports the transcription job completed
- **THEN** the step continues within seconds and succeeds

#### Scenario: Lost event

- **GIVEN** a job whose `captions` step is waiting, and a Transcribe completion event that is never delivered
- **WHEN** 10 minutes have passed since the step started waiting
- **THEN** the step finds the transcription job completed and succeeds

#### Scenario: Service job fails

- **GIVEN** a job whose `captions` step is waiting
- **WHEN** Transcribe reports the transcription job failed
- **THEN** the step is `failed` with a single-line error message

#### Scenario: Event from another stage

- **GIVEN** a `dev` job and an `e2e` job running at the same time in the same AWS account
- **WHEN** Transcribe reports the `e2e` job's transcription completed
- **THEN** only the `e2e` job's step continues

### Requirement: Analysis failures don't fail the job

Analysis steps SHALL NOT count as output steps for `qc_review`: it SHALL wait for them to end, then run whether they succeeded, failed or were skipped. A failed analysis step SHALL be recorded with its error message, and SHALL NOT fail the job.

#### Scenario: Transcription fails

- **GIVEN** a job whose output steps all succeeded and whose `captions` step failed
- **WHEN** the job's processing reaches review
- **THEN** the job is `awaiting_review`, `qc_review` is `running`, and `captions` shows `failed` with its error message

### Requirement: Captions are shown in the players

The job page SHALL offer the job's captions, labelled with their language, in both the preview player and the HLS player when the job has captions. For an audio-only file, which has no picture to show them on, it SHALL show the current caption under the player.

#### Scenario: Turn captions on

- **GIVEN** a succeeded job for a video file whose `captions` step succeeded
- **WHEN** a signed-in user opens its page and turns captions on in the preview or the HLS player
- **THEN** the captions show in time with the speech, labelled with their language

#### Scenario: Audio-only file plays

- **GIVEN** a succeeded job for an audio-only file whose `captions` step succeeded
- **WHEN** a signed-in user plays its preview
- **THEN** the current caption shows under the player in time with the speech, labelled with its language

#### Scenario: No captions

- **GIVEN** a job whose `captions` step was skipped
- **WHEN** a signed-in user opens its page
- **THEN** neither player offers captions
