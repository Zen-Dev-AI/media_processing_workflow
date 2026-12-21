## ADDED Requirements

### Requirement: The worker's content moderation access is limited to its stage

The worker SHALL be able to start and read content moderation jobs, and to pass its own stage's moderation notification role to the moderation service. It SHALL be denied passing any other role, and only its own stage's role SHALL be allowed to publish to that stage's moderation topic.

#### Scenario: Worker passes another role

- **WHEN** the worker's credentials are used to start content moderation with a notification role other than its stage's
- **THEN** the request is denied

#### Scenario: Another stage's role publishes

- **WHEN** the `e2e` stage's notification role is used to publish to the `dev` stage's moderation topic
- **THEN** the request is denied
