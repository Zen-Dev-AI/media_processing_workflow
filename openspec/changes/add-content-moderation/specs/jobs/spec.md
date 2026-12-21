## MODIFIED Requirements

### Requirement: Get a job

The system SHALL return one job via `GET /jobs/:id` to signed-in users: the job's fields as in the job list, its step records (name, status, attempt, progress, start and end times, error message) in step order, and links to its outputs where they exist, including a link to its captions with their language, and its moderation result when moderation ran. An unknown or malformed id SHALL get `404 Not Found`, and a request without a valid access token SHALL get `401 Unauthorized`.

#### Scenario: Job with its steps

- **GIVEN** a succeeded job for a video file
- **WHEN** a signed-in client sends `GET /jobs/<its id>`
- **THEN** the response contains the job, its 11 step records in step order, a thumbnail link, a preview link, the address of its HLS master playlist, a captions link with the captions' language, and its moderation result

#### Scenario: Unknown job

- **WHEN** a signed-in client sends `GET /jobs/<an id no job has>`
- **THEN** the system responds `404 Not Found`

#### Scenario: Not signed in

- **WHEN** a client sends `GET /jobs/<an id>` without a valid access token
- **THEN** the system responds `401 Unauthorized`

#### Scenario: Job processed before steps existed

- **GIVEN** a job that was processed before step records were introduced
- **WHEN** a signed-in client requests it
- **THEN** the response contains the job with an empty list of steps and no output links
