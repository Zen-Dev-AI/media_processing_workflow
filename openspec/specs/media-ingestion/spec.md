# media-ingestion Specification

## Purpose

Defines how media files enter the system: clients request a signed upload, upload the file directly to storage, and each finished upload becomes exactly one processing job.

## Requirements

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

### Requirement: Upload requests are validated

The system SHALL reject an upload request with `400 Bad Request` and a validation error when the content type is not an audio or video type, when the size is zero or above the configured maximum, or when the filename is empty or longer than 255 characters.

#### Scenario: Unsupported content type

- **WHEN** a client sends `POST /uploads` with content type `application/pdf`
- **THEN** the system responds `400 Bad Request`

#### Scenario: File too large

- **WHEN** a client sends `POST /uploads` with a size above the configured maximum
- **THEN** the system responds `400 Bad Request`

#### Scenario: Missing filename

- **WHEN** a client sends `POST /uploads` with an empty filename
- **THEN** the system responds `400 Bad Request`

### Requirement: Storage enforces the upload permission

An upload permission SHALL only allow storing one object for the reserved job id, with exactly the requested content type, a size between 1 byte and the requested size, and only until it expires. Storage SHALL reject any upload outside those limits, and a rejected upload SHALL NOT create a job.

#### Scenario: Upload with a different content type

- **GIVEN** an upload permission for content type `video/mp4`
- **WHEN** the client uploads a file declared as `application/pdf`
- **THEN** storage rejects the upload
- **AND** no job is created

#### Scenario: Upload larger than requested

- **GIVEN** an upload permission requested for a 1 KB file
- **WHEN** the client uploads a 2 KB file with it
- **THEN** storage rejects the upload
- **AND** no job is created

#### Scenario: Expired permission

- **GIVEN** an upload permission whose expiry time has passed
- **WHEN** the client uploads a file with it
- **THEN** storage rejects the upload

### Requirement: Finished uploads create jobs

When an upload finishes, the system SHALL record a job with the reserved job id and status `queued`, record the file's original filename, size and content type on the job, and start its processing. The job SHALL appear in the job list without any further request from the client.

#### Scenario: Upload becomes a job

- **GIVEN** a client has requested an upload and received job id `J`
- **WHEN** the client uploads the file and the upload finishes
- **THEN** within a few seconds the job list contains job `J` with the file's original filename, size and content type
- **AND** job `J` is processed

### Requirement: Each upload creates exactly one job

The system SHALL handle every upload-finished notification at least once and SHALL create at most one job per upload, even when the same notification is delivered more than once.

#### Scenario: Duplicate upload notification

- **GIVEN** a job was created for an upload
- **WHEN** the notification that the upload finished is delivered again
- **THEN** the job list still contains exactly one job for that upload
- **AND** no second processing run starts

### Requirement: Unrecognised objects are ignored

The system SHALL ignore notifications for objects that were not stored through an upload permission, without creating a job and without retrying the notification.

#### Scenario: Object stored outside the upload flow

- **WHEN** a notification arrives for an object whose location does not match a reserved upload
- **THEN** no job is created
- **AND** the notification is not delivered again

### Requirement: Leftover uploads expire

An uploaded file that has not become a job SHALL be deleted from storage automatically after at most two days. Once a job has been created for an upload, its file SHALL be kept in long-term storage and SHALL NOT expire.

#### Scenario: Upload that never became a job

- **GIVEN** a file stored with an upload permission for which no job was created
- **WHEN** two days have passed
- **THEN** the file no longer exists in storage

#### Scenario: File of a processed job

- **GIVEN** a job whose processing has started
- **WHEN** two days have passed
- **THEN** the job's source file still exists in long-term storage
