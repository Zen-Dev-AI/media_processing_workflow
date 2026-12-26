## ADDED Requirements

### Requirement: Only accepted media formats are read

A job whose source file is not in an accepted audio or video container format, such as a playlist, SHALL end in status `failed` without retrying, with the error message `probe: Unsupported media: this file format is not accepted`. The system SHALL NOT read any file or address that such a file names.

#### Scenario: Uploaded playlist

- **GIVEN** a job whose uploaded file is an HLS playlist naming a media file at another address
- **WHEN** its processing runs
- **THEN** the job's status is `failed` with the error message `probe: Unsupported media: this file format is not accepted`
- **AND** the address named in the playlist is never requested

#### Scenario: Common formats

- **WHEN** a user uploads a playable MP4, MOV, WebM, MKV, MP3, WAV, M4A, FLAC or Ogg file
- **THEN** its format is accepted and the job is processed
