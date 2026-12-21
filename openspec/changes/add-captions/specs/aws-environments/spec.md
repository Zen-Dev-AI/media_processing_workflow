## MODIFIED Requirements

### Requirement: The worker has least-privilege access

The worker SHALL be able to read and delete objects under the landing bucket's `uploads/` prefix, to store and read objects under the long-term bucket's `jobs/` prefix, to start, read and delete Transcribe jobs whose names start with its stage's prefix, and to receive and delete messages from its stage's analysis events queue. It SHALL be denied every other storage, queue and analysis action, including reading the upload event queue and reading another stage's Transcribe jobs.

#### Scenario: Worker reads the event queue

- **WHEN** the worker's credentials are used to receive messages from the upload event queue
- **THEN** the request is denied

#### Scenario: Worker deletes a processed file

- **WHEN** the worker's credentials are used to delete an object under `jobs/` in the long-term bucket
- **THEN** the request is denied

#### Scenario: Worker reads another stage's transcription

- **WHEN** the `dev` worker's credentials are used to read a Transcribe job of the `e2e` stage
- **THEN** the request is denied
