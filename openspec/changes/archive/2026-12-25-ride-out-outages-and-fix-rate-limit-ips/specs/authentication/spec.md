## ADDED Requirements

### Requirement: Rate limits tell clients apart

Rate limits SHALL count each client by the network address it connects from, including on a stage where requests arrive through proxies. An address that a client claims in a request header SHALL NOT change how its requests are counted.

#### Scenario: Two clients behind the same proxies

- **GIVEN** a deployed stage where one client has made 5 failed sign-in attempts for `ada@example.com` within 15 minutes
- **WHEN** a client at another address tries to sign in as `ada@example.com`
- **THEN** the attempt is not refused with `429 Too Many Requests`

#### Scenario: Client sends a made-up address

- **GIVEN** a client that has made 5 failed sign-in attempts for one email within 15 minutes
- **WHEN** it tries again with a different made-up address in `X-Forwarded-For`
- **THEN** the system responds `429 Too Many Requests`
