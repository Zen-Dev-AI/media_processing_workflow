# job-updates Specification

## Purpose

How clients learn that a job or one of its steps has changed: an authenticated server-sent event stream from the API, and how the web pages follow it and fall back to polling when it is unavailable.

## Requirements

### Requirement: Job change events

The API SHALL provide a signed-in server-sent events stream at `GET /job-events`. After any change to a job or one of its steps is committed, whichever app made it, every open stream SHALL receive a `job-changed` event within 2 seconds. Its data SHALL be `{"jobId":"<id>","parts":[...]}`: `"job"` in `parts` when the job itself changed, `"steps"` when one of its steps changed (including progress). Clients read the job through the existing endpoints.

#### Scenario: A step change reaches an open stream

- **GIVEN** a signed-in client has `GET /job-events` open
- **WHEN** the worker records a step of job J as `running`
- **THEN** the stream receives a `job-changed` event with data `{"jobId":"<J>","parts":["steps"]}` within 2 seconds

#### Scenario: A new job is announced

- **GIVEN** a signed-in client has `GET /job-events` open
- **WHEN** an upload is handled and its job is created
- **THEN** the stream receives a `job-changed` event naming the new job, whose `parts` include `"job"`

#### Scenario: A review is announced

- **GIVEN** a signed-in client has `GET /job-events` open and job J is `awaiting_review`
- **WHEN** the job is approved
- **THEN** the stream receives a `job-changed` event naming J, whose `parts` include `"job"`

### Requirement: Resync after missed changes

When the API may have missed change announcements (its connection for receiving them was lost and restored), every open stream SHALL receive a `resync` event, and a page receiving it SHALL refetch every job it shows.

#### Scenario: The API's change listener reconnects

- **GIVEN** a signed-in user has the jobs page open and its stream is connected
- **WHEN** the API's connection for receiving change announcements drops and is restored
- **THEN** the stream receives a `resync` event
- **AND** the page refetches its list

### Requirement: Event stream access

`GET /job-events` SHALL require a valid access token sent as a bearer token, like other signed-in endpoints, and SHALL answer 401 without one. The stream SHALL end when the access token used to open it expires, so a client must reconnect with a current token.

#### Scenario: No token

- **WHEN** a client opens `GET /job-events` without a bearer token
- **THEN** the API answers 401 and no stream is opened

#### Scenario: The token expires while the stream is open

- **GIVEN** a stream opened with an access token that expires in 15 minutes
- **WHEN** the token's expiry time passes
- **THEN** the API ends the stream

### Requirement: Event stream heartbeat

An open stream SHALL receive a heartbeat at least every 30 seconds while no events are sent, so that idle connections are kept open by proxies and clients can detect a dead stream.

#### Scenario: A quiet stream

- **GIVEN** a signed-in client has `GET /job-events` open
- **WHEN** no job changes for 60 seconds
- **THEN** the client has received at least two heartbeats in that time

### Requirement: Event stream limit

Each API instance SHALL accept a configured maximum number of open streams and SHALL answer 503 to a request for another one until a stream closes.

#### Scenario: Too many streams

- **GIVEN** an API instance with the configured maximum number of streams open
- **WHEN** a signed-in client opens another
- **THEN** the API answers 503
- **AND** once one of the open streams closes, a new request is accepted

### Requirement: Pages follow job changes

While their stream is open, the jobs page and the job page SHALL update within a few seconds of a change, without a reload and without polling the API at a fixed interval. A page SHALL refetch only what a `job-changed` event concerns: the jobs page its list when the event's `parts` include `"job"`, the job page its job when the event names that job.

#### Scenario: A job page updates from events

- **GIVEN** a signed-in user has a running job's page open and the stream is connected
- **WHEN** the job's steps finish and it reaches `awaiting_review`
- **THEN** the page shows each step's new status and the job's status without a reload
- **AND** the page does not request the job at a fixed interval in that time

#### Scenario: Events for other jobs

- **GIVEN** a signed-in user has job A's page open and the stream is connected
- **WHEN** job B changes
- **THEN** the page does not refetch job A

#### Scenario: Step progress does not refetch the jobs list

- **GIVEN** a signed-in user has the jobs page open and the stream is connected
- **WHEN** a `job-changed` event arrives whose `parts` are only `["steps"]`
- **THEN** the jobs page does not refetch its list

### Requirement: Polling fallback

When a page's stream cannot be opened or drops, the page SHALL go back to refreshing at its usual polling interval and SHALL try to reconnect with increasing delays up to 30 seconds. Once reconnected, the page SHALL refetch once to catch changes missed while disconnected, then stop polling.

#### Scenario: The stream is unavailable

- **GIVEN** `GET /job-events` cannot be reached
- **WHEN** a signed-in user opens a running job's page
- **THEN** the page still shows the job reaching `awaiting_review` without a reload

#### Scenario: The stream comes back

- **GIVEN** a job page whose stream dropped and that is polling
- **WHEN** the stream reconnects
- **THEN** the page refetches the job once and stops polling

### Requirement: Job change batching

The API SHALL batch job changes per stream in windows of at most 250 ms: within a window each job SHALL be named in at most one `job-changed` event, whose `parts` combine every change to that job in the window. A `resync` event SHALL be sent without waiting for a window.

#### Scenario: A burst of changes is combined

- **GIVEN** a signed-in client has `GET /job-events` open
- **WHEN** job J's steps record progress five times and J's status changes, all within 100 ms
- **THEN** the stream receives one `job-changed` event naming J, with `parts` `["job","steps"]`

#### Scenario: Resync is not delayed

- **GIVEN** a signed-in client has `GET /job-events` open and a change to job J is waiting in the current window
- **WHEN** the API's change listener reconnects
- **THEN** the stream receives a `resync` event at once
