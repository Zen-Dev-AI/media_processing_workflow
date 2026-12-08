# Spec Delta

## ADDED Requirements

### Requirement: Set-aside upload events can be listed

The system SHALL return, via `GET /ingestion/set-aside-events` to signed-in users, the approximate number of upload events in the stage's dead-letter queue and up to 10 of them, each with the upload key it refers to (or none when the event cannot be read), when it was first received, and how many times it was received. Listing SHALL NOT remove an event or change how it is handled later.

#### Scenario: Events set aside

- **GIVEN** two upload events were set aside after failing on every attempt
- **WHEN** a signed-in client sends `GET /ingestion/set-aside-events`
- **THEN** the response lists both events with their upload keys
- **AND** after listing, the dead-letter queue still holds both events

#### Scenario: Nothing set aside

- **WHEN** a signed-in client sends `GET /ingestion/set-aside-events` and the dead-letter queue is empty
- **THEN** the system responds `200 OK` with a count of 0 and no events

#### Scenario: Not signed in

- **WHEN** a client sends `GET /ingestion/set-aside-events` without a valid access token
- **THEN** the system responds `401 Unauthorized`

### Requirement: Set-aside upload events can be handled again

The system SHALL, via `POST /ingestion/set-aside-events/redrive` from signed-in users, move every event in the dead-letter queue back to the upload event queue, where each is handled as a new delivery. If a move is already in progress, the request SHALL get `409 Conflict`. The listing SHALL show whether a move is in progress.

#### Scenario: Redrive after an outage

- **GIVEN** an upload event was set aside while the database was unavailable, and the database is available again
- **WHEN** a signed-in client requests the redrive
- **THEN** the event leaves the dead-letter queue and its upload becomes a job

#### Scenario: Redrive of an event whose job already exists

- **GIVEN** a set-aside event for an upload that already became a job
- **WHEN** it is redriven and handled
- **THEN** no second job is created

#### Scenario: Move already in progress

- **GIVEN** a redrive that has not finished
- **WHEN** a signed-in client requests another redrive
- **THEN** the system responds `409 Conflict`

### Requirement: Set-aside events page

The web UI SHALL provide a page, for signed-in users only, that shows the number of set-aside upload events and the listed events, and offers one action that moves them all back for handling. It SHALL show the result of the action, and SHALL say when no events are set aside.

#### Scenario: Move events back from the page

- **GIVEN** a signed-in user on the set-aside events page with events listed
- **WHEN** the user starts the move
- **THEN** the page shows that the events are being moved back and, once they are gone, that none are set aside

#### Scenario: Nothing set aside

- **GIVEN** the dead-letter queue is empty
- **WHEN** a signed-in user opens the set-aside events page
- **THEN** the page says no events are set aside and offers no move action
