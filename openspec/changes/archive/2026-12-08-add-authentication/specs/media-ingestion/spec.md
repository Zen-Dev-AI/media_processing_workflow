# Spec Delta

## MODIFIED Requirements

### Requirement: Request an upload

The system SHALL accept `POST /uploads` from a signed-in user with a filename, content type and size in bytes. When the request is valid, it SHALL reserve a new job id and respond `201 Created` with that job id, an upload URL, the form fields to send with the file, and the time the upload permission expires. Requesting an upload SHALL NOT record a job. A request without a valid access token SHALL get `401 Unauthorized` and reserve nothing.

#### Scenario: Valid upload request

- **GIVEN** a signed-in user
- **WHEN** the client sends `POST /uploads` with filename `clip.mp4`, content type `video/mp4` and a size within the limit
- **THEN** the system responds `201 Created` with a job id, an upload URL, upload form fields and an expiry time
- **AND** no job with that id appears in the job list

#### Scenario: Audio files are accepted

- **GIVEN** a signed-in user
- **WHEN** the client sends `POST /uploads` with content type `audio/mpeg` and a size within the limit
- **THEN** the system responds `201 Created`

#### Scenario: Not signed in

- **WHEN** a client sends `POST /uploads` without a valid access token
- **THEN** the system responds `401 Unauthorized` with no upload URL or form fields
