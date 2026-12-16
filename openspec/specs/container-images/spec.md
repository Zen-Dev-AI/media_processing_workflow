# container-images Specification

## Purpose

Defines how the API and worker are packaged as container images: what an image may and may not contain, how a container starts, stops and migrates the database, and how the containers run locally against a deployed AWS stage. The same images run in a deployed stage.

## Requirements

### Requirement: Each server app builds as a container image

The API and the worker SHALL each build into a container image from a clean checkout of the repository with a single build command per app. The build SHALL NOT need anything outside the repository other than the base image and the package registries.

#### Scenario: Build from a clean checkout

- **GIVEN** a fresh clone of the repository with no installed dependencies and no build output
- **WHEN** the developer builds the API image and the worker image
- **THEN** both builds succeed and each image starts its app when run

### Requirement: Images contain no secrets or development files

An image SHALL NOT contain env files, credentials, the git history, test fixtures, tests, or development-only dependencies. Configuration and secrets SHALL reach a container only at run time, through its environment.

#### Scenario: Env files stay out of the image

- **GIVEN** `apps/api/.env` and `apps/worker/.env` exist with real settings
- **WHEN** the images are built
- **THEN** neither image contains an `.env` file or any value from one

#### Scenario: Only production dependencies

- **WHEN** an image is built
- **THEN** it contains the app's production dependencies and the workspace packages the app imports, and no test runner, compiler or linter

### Requirement: Containers run without root

The app process in each container SHALL run as a non-root user.

#### Scenario: Process user

- **WHEN** a container from either image is running
- **THEN** its app process runs as a user other than root

### Requirement: Containers stop cleanly

A container SHALL pass the stop signal to the app, so the app runs its normal shutdown: the API stops accepting requests and closes its connections, and the worker stops polling for new tasks and lets running activities finish or be retried.

#### Scenario: Stop a running worker

- **GIVEN** the worker container is running and polling Temporal
- **WHEN** the container is stopped
- **THEN** the worker logs its normal shutdown and exits before the stop timeout, without being killed

### Requirement: The worker image carries its own media tools

The worker image SHALL include `ffprobe` and `ffmpeg`, so probing and transcoding work without anything installed on the host.

#### Scenario: Process an upload from the container

- **GIVEN** the worker runs from its image, even on a host with no FFmpeg installed
- **WHEN** a valid media file is uploaded
- **THEN** the job is probed and transcoded and reaches `awaiting_review`, as it does with `pnpm dev`

### Requirement: The database is migrated from the API image

The API image SHALL provide a one-off command that applies all pending database migrations and exits, zero on success and non-zero on failure. Running it against an up-to-date database SHALL change nothing. The API itself SHALL NOT migrate the database on startup.

#### Scenario: Migrate an empty database

- **GIVEN** an empty database
- **WHEN** the migration command runs from the API image
- **THEN** every migration is applied and the command exits with status zero

#### Scenario: Migrate twice

- **GIVEN** a database the migration command has already brought up to date
- **WHEN** the command runs again
- **THEN** it applies nothing and exits with status zero

#### Scenario: Database unreachable

- **GIVEN** the database cannot be reached
- **WHEN** the migration command runs
- **THEN** it exits with a non-zero status and logs the connection error

### Requirement: The containers run locally against a deployed stage

Developers SHALL be able to run the API, worker and migration as containers next to the local Postgres and Temporal, using the same app settings as `pnpm dev` and the `dev` AWS stage. Starting only Postgres and Temporal for `pnpm dev` SHALL keep working as before.

#### Scenario: Run the apps as containers

- **GIVEN** the `dev` stage is deployed, its settings are in the apps' env files, and the developer is signed in to AWS
- **WHEN** the developer starts the containers
- **THEN** the migration runs first, then the API answers on its usual port and the worker polls Temporal, and the web app run with `pnpm dev` can sign in, upload a file and follow the job to `awaiting_review`

#### Scenario: Infrastructure only

- **WHEN** the developer starts the compose services without choosing the apps
- **THEN** only Postgres and Temporal start, as before this change
