## ADDED Requirements

### Requirement: Content moderation

The `moderation` step SHALL scan a job's preview for unsafe content with a content moderation service, keeping labels found with at least 60% confidence. It SHALL be `skipped` for audio-only sources and when moderation is turned off for the stage. It SHALL NOT change the job's status or decide its review.

#### Scenario: Flagged content

- **GIVEN** a job for a video file that shows violence at 0:42
- **WHEN** its `moderation` step succeeds
- **THEN** the job's moderation result is flagged, with a violence label first seen at about 42 seconds
- **AND** the job is `awaiting_review` like any other

#### Scenario: Nothing found

- **GIVEN** a job for a video file with no unsafe content
- **WHEN** its `moderation` step succeeds
- **THEN** the job's moderation result is clear, with no labels

#### Scenario: Audio-only file

- **GIVEN** a job for an audio-only file
- **WHEN** the job ends
- **THEN** its `moderation` step is `skipped` and the job has no moderation result

#### Scenario: Moderation turned off

- **GIVEN** a stage with moderation turned off
- **WHEN** a job ends there
- **THEN** its `moderation` step is `skipped` and no moderation was requested

### Requirement: Moderation result

A job's moderation result SHALL list, for each label kept, its name, its parent category, its highest confidence, when it first appears in the video, and how many times it was detected. A job with no labels kept SHALL be recorded as checked and clear.

#### Scenario: Repeated label

- **GIVEN** a video in which violence is detected at 0:42, 0:43 and 1:10 with confidences 70%, 94% and 81%
- **WHEN** its `moderation` step succeeds
- **THEN** the result has one violence label with confidence 94%, first seen at 0:42, detected 3 times

### Requirement: Moderation flags are shown to the reviewer

The job page SHALL show the moderation result next to the review controls: each flagged label with its category, highest confidence and first timestamp, or that the job was checked and nothing was found, or that moderation didn't run. Selecting a label's timestamp SHALL move the preview player to that time.

#### Scenario: Review a flagged job

- **GIVEN** a job that is `awaiting_review` with a violence label first seen at 0:42
- **WHEN** a signed-in user opens its page
- **THEN** the review panel lists the violence label with its confidence and `0:42`
- **AND** selecting `0:42` moves the preview to 42 seconds

#### Scenario: Moderation failed

- **GIVEN** a job that is `awaiting_review` whose `moderation` step failed
- **WHEN** a signed-in user opens its page
- **THEN** the review panel says moderation didn't run, and the user can still approve or reject the job
