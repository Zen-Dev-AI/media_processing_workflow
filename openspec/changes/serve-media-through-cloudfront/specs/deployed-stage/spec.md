## ADDED Requirements

### Requirement: Job outputs are served from the public address

Staging SHALL serve job outputs (thumbnail, preview, captions, HLS playlists and segments) from its one public HTTPS address under `/jobs/<id>/outputs/`, cached at the edge, and only to requests that carry a valid signed cookie for that job. Viewing a job's page SHALL be enough for its outputs to play: no other sign-in step and no cross-site request.

#### Scenario: Watch a job in staging

- **GIVEN** a signed-in user in staging and a job whose outputs exist
- **WHEN** the user opens the job's page
- **THEN** the thumbnail shows, and the preview and the HLS stream play, all loaded from the staging address

#### Scenario: Cookie expires

- **GIVEN** a job page opened more than 1 hour ago and not refreshed since
- **WHEN** the player requests another segment
- **THEN** the CDN refuses it, and reloading the job refreshes the cookie so playback works again

#### Scenario: Segments are cached

- **GIVEN** a segment that one viewer already loaded
- **WHEN** another signed-in viewer requests it from the same edge location
- **THEN** CloudFront serves it from its cache
