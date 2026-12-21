## MODIFIED Requirements

### Requirement: Outputs are delivered through short-lived links

The system SHALL give a job's outputs to signed-in users only, either as signed links or through a signed cookie that covers only that job's outputs. Either SHALL stop working within 1 hour. Its stored files SHALL NOT be reachable without a valid signature.

#### Scenario: Link to the preview

- **GIVEN** a job whose `preview` step succeeded
- **WHEN** a signed-in client requests the job
- **THEN** the response includes a preview link that plays in a browser

#### Scenario: Expired link

- **GIVEN** a preview link returned more than 1 hour ago
- **WHEN** a client requests it
- **THEN** storage refuses the request

#### Scenario: Cookie covers one job

- **GIVEN** a stage that serves outputs through its CDN, and a signed-in user who opened job A's page
- **WHEN** the browser requests a file of job B, whose page the user hasn't opened
- **THEN** the CDN refuses the request

### Requirement: HLS playback

The system SHALL serve a job's HLS master playlist, rendition playlists and segments to signed-in users only, so an HLS player in the web app can play the stream: either through the API with every segment listed as a short-lived link, or through the stage's CDN, which serves the playlists as stored and requires the job's signed cookie for every file. A request without a valid access token SHALL get `401 Unauthorized`, and a job with no master playlist SHALL get `404 Not Found`.

#### Scenario: Play the stream

- **GIVEN** a job whose `hls_playlist` step succeeded
- **WHEN** a signed-in client fetches its master playlist, then a rendition playlist, then that rendition's segments
- **THEN** every request succeeds and the segments play in an HLS player

#### Scenario: Not signed in

- **WHEN** a client fetches a job's master playlist without a valid access token
- **THEN** the system responds `401 Unauthorized`

#### Scenario: No stream

- **GIVEN** a job for an audio-only file
- **WHEN** a signed-in client fetches its master playlist
- **THEN** the system responds `404 Not Found`

#### Scenario: Play through the CDN

- **GIVEN** a stage that serves outputs through its CDN, and a job whose `hls_playlist` step succeeded
- **WHEN** a signed-in user opens the job's page
- **THEN** the player loads the master playlist, a rendition playlist and its segments from the stage's public address, and the stream plays

#### Scenario: CDN request without the cookie

- **GIVEN** a stage that serves outputs through its CDN
- **WHEN** a client requests a job's segment from the CDN without a valid signed cookie
- **THEN** the CDN responds `403 Forbidden`, even if that segment is cached
