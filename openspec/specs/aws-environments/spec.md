# aws-environments Specification

## Purpose

Defines the AWS environments (stages) the system's storage and upload events run in: what each stage contains, the least-privilege access each app gets, how a stage's settings reach the apps, and how a stage is created and torn down.

## Requirements

### Requirement: Stages are isolated

Each stage (`dev`, `e2e` and `staging`) SHALL have its own landing bucket, long-term bucket, upload event queue and dead-letter queue. The `staging` stage SHALL also have its own database. An upload stored in one stage SHALL NOT create a job, or be read or changed, by apps configured for another stage.

#### Scenario: E2E upload stays in the e2e stage

- **GIVEN** the `dev` and `e2e` stages are deployed and apps are running for both
- **WHEN** a file is uploaded through the e2e API
- **THEN** a job is created only in the e2e database
- **AND** the file is stored only in the `e2e` stage's buckets

#### Scenario: Staging upload stays in the staging stage

- **GIVEN** the `dev` and `staging` stages are deployed, with the local apps running against `dev`
- **WHEN** a file is uploaded through the staging address
- **THEN** a job is created only in the staging database, and the file is stored only in the `staging` stage's buckets

### Requirement: Browser uploads come only from the stage's web app

A stage's landing bucket SHALL accept browser upload requests only from that stage's web app origin (`http://localhost:3000` for `dev`, `http://localhost:3100` for `e2e`). Browsers SHALL block upload requests from any other origin.

#### Scenario: Upload from the stage's web app

- **WHEN** the dev web app at `http://localhost:3000` uploads a file with a valid upload permission
- **THEN** the browser allows the request and storage stores the file

#### Scenario: Upload from another origin

- **WHEN** a page served from any other origin tries to upload a file to the `dev` landing bucket
- **THEN** the browser blocks the request

### Requirement: Storage is private

A stage's buckets SHALL NOT be publicly accessible, and SHALL reject requests that do not use TLS. Files SHALL be readable only with app credentials or a signed URL.

#### Scenario: Anonymous read

- **WHEN** a request without credentials or a signature asks for a stored file
- **THEN** storage denies the request

#### Scenario: Request without TLS

- **WHEN** a correctly signed request is sent over plain HTTP
- **THEN** storage denies the request

### Requirement: Events that keep failing are set aside

An upload event that is received 10 times without being handled SHALL be moved to the stage's dead-letter queue and kept there for 14 days, so it stops being redelivered and can still be inspected.

#### Scenario: Event that cannot be handled

- **GIVEN** an upload event that the API fails to handle on every attempt
- **WHEN** it has been received 10 times
- **THEN** it is in the dead-letter queue and no longer delivered to the API

### Requirement: The API has least-privilege access

The API SHALL be able to sign uploads to the landing bucket's `uploads/` prefix, read information about objects there, receive and delete messages from its stage's upload event queue, read job output files in the long-term bucket (to sign links to them), and inspect its stage's dead-letter queue and move its messages back to the upload event queue. It SHALL be denied every other storage and queue action, including reading a job's source file in the long-term bucket and storing anything there.

#### Scenario: API reads the long-term bucket

- **WHEN** the API's credentials are used to read a job's source file in the long-term bucket
- **THEN** the request is denied

#### Scenario: API reads a job output file

- **WHEN** the API's credentials are used to read a job's thumbnail in the long-term bucket
- **THEN** the request succeeds

#### Scenario: API writes to the long-term bucket

- **WHEN** the API's credentials are used to store an object in the long-term bucket
- **THEN** the request is denied

#### Scenario: API writes outside the upload prefix

- **WHEN** the API's credentials are used to store an object outside `uploads/` in the landing bucket
- **THEN** the request is denied

#### Scenario: API moves set-aside events back

- **WHEN** the API's credentials are used to start moving the dead-letter queue's messages back to the upload event queue
- **THEN** the request succeeds

### Requirement: The worker has least-privilege access

The worker SHALL be able to read and delete objects under the landing bucket's `uploads/` prefix, to store and read objects under the long-term bucket's `jobs/` prefix, to start, read and delete Transcribe jobs whose names start with its stage's prefix, and to receive and delete messages from its stage's analysis events queue. It SHALL be denied every other storage, queue and analysis action, including reading the upload event queue and reading another stage's Transcribe jobs.

#### Scenario: Worker reads the event queue

- **WHEN** the worker's credentials are used to receive messages from the upload event queue
- **THEN** the request is denied

#### Scenario: Worker deletes a processed file

- **WHEN** the worker's credentials are used to delete an object under `jobs/` in the long-term bucket
- **THEN** the request is denied

#### Scenario: Worker reads another stage's transcription

- **WHEN** the `dev` worker's credentials are used to read a Transcribe job of the `e2e` stage
- **THEN** the request is denied

### Requirement: Missing files are reported as missing

When an app checks for a file under a prefix it may access and the file does not exist, storage SHALL report it as not found rather than access denied, so the app can tell a missing file from a permission problem.

#### Scenario: Promote retried after it already succeeded

- **GIVEN** a job whose upload was already moved to long-term storage
- **WHEN** the worker repeats the move
- **THEN** it finds the upload missing and the source present, and the job continues without a retry or an access error

### Requirement: Apps use temporary credentials

The API and worker SHALL get AWS access only through their own role, with temporary credentials:

- run locally (from source or as local containers), by assuming the role with credentials derived from the developer's sign-in;
- in a deployed stage, as the role of their running task.

No long-lived AWS access keys SHALL be stored in the repository, the apps' env files, a container image or a container's environment.

#### Scenario: Developer signed in

- **GIVEN** the developer has signed in to AWS
- **WHEN** the API and worker start
- **THEN** each one uses its own role's temporary credentials

#### Scenario: Apps running as containers

- **GIVEN** the developer has signed in to AWS on the host
- **WHEN** the API and worker start as local containers
- **THEN** each one uses its own role's temporary credentials, derived from the host's sign-in, and the container's environment holds no AWS access key

#### Scenario: Apps running in a deployed stage

- **GIVEN** the staging stage is deployed
- **WHEN** its API and worker make storage and queue requests
- **THEN** each one uses its own role's temporary credentials, with no developer sign-in involved, and each role can do only what its local counterpart can

#### Scenario: Sign-in expired

- **GIVEN** the developer's AWS sign-in has expired
- **WHEN** a locally running app makes a storage or queue request
- **THEN** the request fails with a credentials error until the developer signs in again, and no job is lost: pending upload events stay in the queue

### Requirement: Apps are configured from the deployed stage

After a stage is deployed, a single command SHALL write that stage's resource names and role identifiers into the configuration of the apps and tests that use it. Developers SHALL NOT need to copy names by hand.

#### Scenario: Configure after deploy

- **GIVEN** the `dev` stage has just been deployed
- **WHEN** the developer runs the configuration command
- **THEN** the API and worker env files contain the `dev` stage's bucket names, queue URL and role profiles

### Requirement: A stage can be removed with one command

Removing a stage with a single command SHALL delete all of its buckets (including the files in them), queues and roles, together with everything else the stage created. That includes the log groups of its deploy-time helper functions, and deploy assets that no remaining stack uses. The command SHALL leave no billable resources behind, other than secrets the developer created and owns.

#### Scenario: Remove a stage that holds files

- **GIVEN** the `dev` stage's buckets contain uploaded and processed files
- **WHEN** the developer removes the `dev` stage
- **THEN** its buckets, queues and roles no longer exist

#### Scenario: No helper leftovers

- **GIVEN** the `e2e` stage has been deployed and used
- **WHEN** the developer removes it
- **THEN** no log group of the stage's helper functions remains, and the deploy assets of other deployed stacks are untouched

### Requirement: E2E runs check their environment first

Before running tests, the e2e suite SHALL check that the developer is signed in to AWS and that the `e2e` stage is deployed and configured. If either check fails, it SHALL stop with a message naming the missing step.

#### Scenario: Not signed in

- **GIVEN** the developer's AWS sign-in has expired
- **WHEN** the developer runs the e2e suite
- **THEN** it stops before any test runs, with a message telling them to sign in to AWS

#### Scenario: Stage not deployed

- **GIVEN** the `e2e` stage is not deployed
- **WHEN** the developer runs the e2e suite
- **THEN** it stops before any test runs, with a message telling them to deploy the `e2e` stage

### Requirement: Browsers read job outputs only from the stage's web app

A stage's long-term bucket SHALL allow browser read requests made by scripts (such as an HLS player fetching segments with a signed link) only from that stage's web app origin. Browsers SHALL block such requests from any other origin.

#### Scenario: HLS player in the stage's web app

- **WHEN** the dev web app at `http://localhost:3000` fetches a job's HLS segment with a signed link
- **THEN** the browser allows the response

#### Scenario: Script on another origin

- **WHEN** a page served from any other origin fetches a job's HLS segment with a signed link
- **THEN** the browser blocks the response
