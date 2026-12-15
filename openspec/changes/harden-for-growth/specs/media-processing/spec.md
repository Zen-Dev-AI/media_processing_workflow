# Spec Delta

## ADDED Requirements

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
