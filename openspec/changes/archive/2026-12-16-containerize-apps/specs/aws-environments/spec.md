## MODIFIED Requirements

### Requirement: Apps use temporary credentials

The API and worker SHALL get AWS access by assuming their own role with temporary credentials derived from the developer's sign-in. This SHALL hold whether the apps run from source or as local containers. No long-lived AWS access keys SHALL be stored in the repository, the apps' env files, a container image or a container's environment.

#### Scenario: Developer signed in

- **GIVEN** the developer has signed in to AWS
- **WHEN** the API and worker start
- **THEN** each one uses its own role's temporary credentials

#### Scenario: Apps running as containers

- **GIVEN** the developer has signed in to AWS on the host
- **WHEN** the API and worker start as local containers
- **THEN** each one uses its own role's temporary credentials, derived from the host's sign-in, and the container's environment holds no AWS access key

#### Scenario: Sign-in expired

- **GIVEN** the developer's AWS sign-in has expired
- **WHEN** an app makes a storage or queue request
- **THEN** the request fails with a credentials error until the developer signs in again, and no job is lost: pending upload events stay in the queue
