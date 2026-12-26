# media-processing Specification

## Purpose

Defines the processing steps every job runs, the files each step produces from the uploaded source and when a step is skipped, the per-step records that show a job's progress, and how the produced files are delivered for viewing and playback.

## Requirements

### Requirement: Processing steps

Every job SHALL run the same steps in this order: `promote`, then `probe`, then the output steps `thumbnail`, `preview`, `hls_360p`, `hls_720p` and `hls_1080p` side by side, then `hls_playlist` once every `hls_*` rendition step has ended, then `captions` once `preview` has ended, and last `qc_review` once `thumbnail`, `preview`, `hls_playlist` and `captions` have ended. A step SHALL start only after every step it follows has ended.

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

### Requirement: Step records

Each job SHALL have one record per step, created when processing begins, with the step's status (`pending`, `running`, `succeeded`, `failed` or `skipped`), its current attempt number, the time it started and ended, and the error message of its last failed attempt. The error message SHALL be a single human-readable line without stack traces.

#### Scenario: Records created when processing begins

- **WHEN** a job's processing begins
- **THEN** the job has a record for each of its 10 steps, each `pending`

#### Scenario: Step retried after an error

- **GIVEN** a step whose first attempt fails with an error that retrying can fix
- **WHEN** the step is attempted again
- **THEN** its record is `running` with attempt 2 and still shows the first attempt's error message
- **AND** once the second attempt succeeds the record is `succeeded` with no error message

### Requirement: Long steps report progress

The `preview` and HLS rendition steps SHALL report, while running, how far through the source they are as a percentage from 0 to 100, updated at least every 5 seconds.

#### Scenario: Progress while transcoding

- **GIVEN** a job for a video file long enough to take more than 5 seconds to transcode
- **WHEN** its `preview` step is running
- **THEN** its record shows a progress percentage that rises over time and is 100 when the step succeeds

### Requirement: Thumbnail

For a source with a video stream, the `thumbnail` step SHALL store a JPEG image of one frame of the video, at most 640 pixels wide and keeping the video's aspect ratio. For an audio-only source the step SHALL be `skipped`.

#### Scenario: Video thumbnail

- **GIVEN** a job for a 320x240 video file
- **WHEN** its `thumbnail` step succeeds
- **THEN** the job has a JPEG thumbnail 320 pixels wide and 240 pixels high

#### Scenario: Audio-only file

- **GIVEN** a job for an audio file with no video stream
- **WHEN** its processing ends
- **THEN** its `thumbnail` step is `skipped` and the job has no thumbnail

### Requirement: Preview

The `preview` step SHALL store a file a browser can play directly. For a source with a video stream, it is an MP4 file with H.264 video no taller than 720 pixels (never taller than the source), keeping the aspect ratio, and AAC audio when the source has audio. For an audio-only source, it is an AAC audio file in an MP4 container.

#### Scenario: Large video is scaled down

- **GIVEN** a job for a 1920x1080 video file with audio
- **WHEN** its `preview` step succeeds
- **THEN** the preview is an MP4 file with 1280x720 H.264 video and AAC audio

#### Scenario: Small video is not scaled up

- **GIVEN** a job for a 320x240 video file
- **WHEN** its `preview` step succeeds
- **THEN** the preview's video is 320x240

#### Scenario: Audio-only preview

- **GIVEN** a job for an audio file with no video stream
- **WHEN** its `preview` step succeeds
- **THEN** the preview is an AAC audio file in an MP4 container with no video

### Requirement: HLS renditions

For a source with a video stream, each HLS rendition step SHALL store an HLS stream of the source at its height (360, 720 or 1080 pixels, keeping the aspect ratio), with segments of about 6 seconds. A rendition taller than the source SHALL be `skipped`, except `hls_360p`, which always runs. For an audio-only source every HLS step SHALL be `skipped`.

#### Scenario: Renditions follow the source height

- **GIVEN** a job for a 1280x720 video file
- **WHEN** its processing ends
- **THEN** `hls_360p` and `hls_720p` succeeded and `hls_1080p` is `skipped`

#### Scenario: Source smaller than the smallest rendition

- **GIVEN** a job for a 320x240 video file
- **WHEN** its processing ends
- **THEN** `hls_360p` succeeded without scaling the video up, and `hls_720p` and `hls_1080p` are `skipped`

#### Scenario: Audio-only file has no HLS

- **GIVEN** a job for an audio file with no video stream
- **WHEN** its processing ends
- **THEN** every HLS step, `hls_playlist` included, is `skipped`

### Requirement: HLS playlist

The `hls_playlist` step SHALL store a master playlist listing every HLS rendition that succeeded, each with its resolution and bandwidth. If no rendition succeeded, the step SHALL be `skipped`.

#### Scenario: Master playlist lists produced renditions

- **GIVEN** a job whose `hls_360p` and `hls_720p` steps succeeded and `hls_1080p` was skipped
- **WHEN** its `hls_playlist` step succeeds
- **THEN** the master playlist lists the 360p and 720p renditions and not 1080p

### Requirement: Output step failures

A failing output step SHALL NOT stop the other output steps. When an output step fails after its retries, the job's processing SHALL still finish every other output step before the job ends, and the files the other steps produced SHALL stay available.

#### Scenario: Thumbnail fails, other outputs complete

- **GIVEN** a job whose `thumbnail` step fails on every attempt
- **WHEN** the job ends
- **THEN** `thumbnail` is `failed` with its error message
- **AND** `preview` and the HLS steps succeeded and their files are available

### Requirement: QC review step

The `qc_review` step SHALL run only when every output step that was not skipped succeeded; otherwise it SHALL be `skipped`. While it runs it SHALL wait, without a time limit, for a person to approve or reject the job's outputs. An approval SHALL make it `succeeded`; a rejection SHALL make it `failed` with the error message `Rejected: ` followed by the reviewer's note.

#### Scenario: Waiting for review

- **GIVEN** a job whose output steps all succeeded or were skipped
- **WHEN** its `hls_playlist` and `captions` steps have ended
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

### Requirement: Outputs are delivered through short-lived links

The system SHALL return a job's thumbnail and preview to signed-in users only as links that stop working within 1 hour. Its stored files SHALL NOT be reachable without a signed link.

#### Scenario: Link to the preview

- **GIVEN** a job whose `preview` step succeeded
- **WHEN** a signed-in client requests the job
- **THEN** the response includes a preview link that plays in a browser

#### Scenario: Expired link

- **GIVEN** a preview link returned more than 1 hour ago
- **WHEN** a client requests it
- **THEN** storage refuses the request

### Requirement: HLS playback

The system SHALL serve a job's HLS master playlist and rendition playlists to signed-in users only, with every segment listed as a short-lived link, so an HLS player in the web app can play the stream. A request without a valid access token SHALL get `401 Unauthorized`, and a job with no master playlist SHALL get `404 Not Found`.

#### Scenario: Play the stream

- **GIVEN** a job whose `hls_playlist` step succeeded
- **WHEN** a signed-in client fetches its master playlist, then a rendition playlist, then that rendition's segments
- **THEN** every request succeeds and the segments play in an HLS player

#### Scenario: Not signed in

- **WHEN** a client fetches a job's master playlist without a valid access token
- **THEN** the system responds `401 Unauthorized`

#### Scenario: No stream

- **GIVEN** a job for an audio-only file
- **WHEN** a signed-in client fetches its master playlist
- **THEN** the system responds `404 Not Found`

### Requirement: Transcodes do not depend on link lifetimes

The `preview` and HLS rendition steps SHALL succeed for any supported source within their time limit, however long the transcode takes, without depending on how long a signed link to the source stays valid. Processing SHALL read a source only as the media format its probe found, never following references inside it to other files or addresses.

#### Scenario: Long transcode

- **GIVEN** a job for a video whose `hls_1080p` step takes 20 minutes
- **WHEN** the step runs
- **THEN** it succeeds on its first attempt

#### Scenario: Source that references other files

- **GIVEN** a job for an upload whose content is a playlist naming other files
- **WHEN** its outputs are made
- **THEN** no output contains the content of a file the playlist names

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
