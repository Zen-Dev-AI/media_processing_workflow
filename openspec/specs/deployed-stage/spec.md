# deployed-stage Specification

## Purpose

Defines the deployed staging stage: a short-lived, public environment that runs the whole system in AWS. It covers how users reach it, how the apps get their database, orchestration and secrets, how a new version is rolled out, and how the stage is created and removed.

## Requirements

### Requirement: One public HTTPS address serves the web app and the API

The staging stage SHALL serve the web app and the API from one public HTTPS address: the web app at its root, and the API under `/api`. Plain HTTP requests SHALL be redirected to HTTPS. The API SHALL treat that address as its only allowed web origin, and the browser upload and media-playback rules that apply to a stage's web app SHALL apply to it.

#### Scenario: Open the app

- **GIVEN** the staging stage is deployed
- **WHEN** a user opens the stage's address over HTTPS
- **THEN** the web app loads, and its API calls go to `/api` on the same address

#### Scenario: Deep link

- **WHEN** a user opens a page of the web app directly, such as a job's page
- **THEN** the web app loads that page instead of an error

#### Scenario: Unknown API path

- **WHEN** a client requests an API path that does not exist
- **THEN** the response is the API's own `404` error body, not the web app

#### Scenario: Plain HTTP

- **WHEN** a user opens the address over plain HTTP
- **THEN** they are redirected to the HTTPS address

### Requirement: The apps can be reached only through the public address

The API SHALL be reachable from the internet only through the stage's public address. The API and worker containers and the database SHALL accept no connections from the internet.

#### Scenario: Direct access refused

- **GIVEN** the staging stage is deployed
- **WHEN** a client tries to connect directly to the API's load balancer, a container or the database from the internet
- **THEN** the connection is not possible

### Requirement: The whole processing flow works in staging

In the staging stage, a signed-in user SHALL be able to do everything they can do locally: upload a file, follow the job's progress live, review it, and play its outputs. The orchestration service and the database SHALL be managed services, not containers the stage runs itself.

#### Scenario: Upload to completion

- **GIVEN** a user has signed up and signed in on the staging address
- **WHEN** they upload a valid media file and approve the job when it reaches `awaiting_review`
- **THEN** the job list updates live through every status to `completed`, and the job page plays the transcoded outputs

#### Scenario: Session survives a reload

- **GIVEN** a signed-in user on the staging address
- **WHEN** they reload the page after their access token has expired
- **THEN** they stay signed in, because the refresh cookie is sent to the token endpoint under `/api`

### Requirement: Secrets are supplied only at run time

The staging stage's secrets (the orchestration API key, the token signing secret and the database credentials) SHALL reach the apps only when the containers start. They SHALL NOT appear in the repository, the deployment template, a container image or the containers' plain configuration. The orchestration API key SHALL be read from a secret the developer created, which removing the stage leaves in place.

#### Scenario: Inspect the deployment

- **GIVEN** the staging stage is deployed
- **WHEN** someone reads the deployment template, the task definitions' environment or the images
- **THEN** no secret value appears in them, only references to where each secret is stored

#### Scenario: Remove and redeploy

- **GIVEN** the staging stage was removed
- **WHEN** the developer deploys it again
- **THEN** the deploy uses the same orchestration API key without the developer entering it again

### Requirement: A new version takes traffic only after the database is migrated

Each time a new version of the API starts in the staging stage, pending database migrations SHALL be applied first, and the API SHALL start serving only if they succeed. If the migration fails, the new version SHALL NOT take traffic, and the running version SHALL keep serving. The worker MAY start before the first migration finishes, as long as no job is lost: work that fails meanwhile is retried.

#### Scenario: First deploy

- **GIVEN** no staging stage exists
- **WHEN** the developer deploys it
- **THEN** the migrations run against the new empty database before the API starts, and the API reports ready

#### Scenario: Failed migration

- **GIVEN** a running staging stage
- **WHEN** a deploy includes a migration that fails
- **THEN** the new version of the API never starts, the deploy reports the failure, and the previous version keeps running against the unchanged database

### Requirement: The stage is deployed and removed with one command each

The developer SHALL deploy the staging stage with one command, which builds the web app and the container images and prints the public address. One command SHALL remove it, deleting the database without keeping a snapshot, and every other resource the stage created. Afterwards, nothing the stage created SHALL keep billing, except the developer-owned orchestration API key secret.

#### Scenario: Deploy

- **GIVEN** the developer is signed in to AWS, Docker is running, and the orchestration API key secret exists
- **WHEN** they run the deploy command for `staging`
- **THEN** the stage is created or updated, and the command prints its HTTPS address

#### Scenario: Remove

- **GIVEN** the staging stage is deployed and holds jobs and files
- **WHEN** the developer runs the remove command for `staging`
- **THEN** the database, containers, load balancer, network, distribution, buckets, queues, roles, log groups, stack-created secrets and pushed images are gone, and the orchestration API key secret still exists

### Requirement: The stage costs little to run

The staging stage SHALL have no NAT gateways, and SHALL use the smallest sizes that run the walkthrough: one task per app and a single small database instance.

#### Scenario: Inspect the deployed stage

- **GIVEN** the staging stage is deployed
- **WHEN** the developer checks its resources
- **THEN** there is no NAT gateway, each app runs one task, and the database is one instance of the smallest burstable size
