## MODIFIED Requirements

### Requirement: Storage is private

A stage's buckets SHALL NOT be publicly accessible, and SHALL reject requests that do not use TLS. Files SHALL be readable only with app credentials, a signed URL, or through the stage's CDN for requests that carry a valid CloudFront signature.

#### Scenario: Anonymous read

- **WHEN** a request without credentials or a signature asks for a stored file
- **THEN** storage denies the request

#### Scenario: Request without TLS

- **WHEN** a correctly signed request is sent over plain HTTP
- **THEN** storage denies the request

#### Scenario: Another distribution reads the bucket

- **WHEN** a CloudFront distribution other than the stage's own asks the media bucket for a job's output
- **THEN** storage denies the request
