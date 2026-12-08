# Spec Delta

## MODIFIED Requirements

### Requirement: The API has least-privilege access

The API SHALL be able to sign uploads to the landing bucket's `uploads/` prefix, read information about objects there, receive and delete messages from its stage's upload event queue, read job output files in the long-term bucket (to sign links to them), and inspect its stage's dead-letter queue and move its messages back to the upload event queue. It SHALL be denied every other storage and queue action, including reading a job's source file in the long-term bucket and storing anything there.

#### Scenario: API reads the long-term bucket

- **WHEN** the API's credentials are used to read a job's source file in the long-term bucket
- **THEN** the request is denied

#### Scenario: API reads a job output file

- **WHEN** the API's credentials are used to read a job's thumbnail in the long-term bucket
- **THEN** the request succeeds

#### Scenario: API writes to the long-term bucket

- **WHEN** the API's credentials are used to store an object in the long-term bucket
- **THEN** the request is denied

#### Scenario: API writes outside the upload prefix

- **WHEN** the API's credentials are used to store an object outside `uploads/` in the landing bucket
- **THEN** the request is denied

#### Scenario: API moves set-aside events back

- **WHEN** the API's credentials are used to start moving the dead-letter queue's messages back to the upload event queue
- **THEN** the request succeeds

## ADDED Requirements

### Requirement: Browsers read job outputs only from the stage's web app

A stage's long-term bucket SHALL allow browser read requests made by scripts (such as an HLS player fetching segments with a signed link) only from that stage's web app origin. Browsers SHALL block such requests from any other origin.

#### Scenario: HLS player in the stage's web app

- **WHEN** the dev web app at `http://localhost:3000` fetches a job's HLS segment with a signed link
- **THEN** the browser allows the response

#### Scenario: Script on another origin

- **WHEN** a page served from any other origin fetches a job's HLS segment with a signed link
- **THEN** the browser blocks the response
