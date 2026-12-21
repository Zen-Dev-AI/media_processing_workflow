## MODIFIED Requirements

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
