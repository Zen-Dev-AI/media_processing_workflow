## MODIFIED Requirements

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

## ADDED Requirements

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
