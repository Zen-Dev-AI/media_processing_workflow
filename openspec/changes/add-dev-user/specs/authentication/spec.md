## ADDED Requirements

### Requirement: Development user

In development, with a development user's email and password configured, the API SHALL make sure an ordinary account with that email and password exists before it accepts requests, leaving an existing one unchanged. In other environments it SHALL create none, and in production it SHALL refuse to start with one configured. The password SHALL never be logged.

#### Scenario: Empty database

- **GIVEN** the API runs in development with the development user `admin@test.com` and a password configured, and no account for that email
- **WHEN** the API starts
- **THEN** an account for `admin@test.com` exists
- **AND** `POST /auth/token` with that email and the configured password responds `200 OK`

#### Scenario: The account already exists

- **GIVEN** the API runs in development with the development user `admin@test.com` configured, and an account for that email already exists
- **WHEN** the API starts
- **THEN** no second account is created and the existing account's password is unchanged

#### Scenario: Not configured

- **GIVEN** the API runs in development with no development user configured, or with empty values
- **WHEN** the API starts
- **THEN** no account is created

#### Scenario: Test environment

- **GIVEN** the API runs in the test environment with a development user configured
- **WHEN** the API starts
- **THEN** no account is created

#### Scenario: Production

- **GIVEN** the API is configured for production with a development user email or password set
- **WHEN** the API starts
- **THEN** it exits with a configuration error naming the development user settings, before accepting requests

### Requirement: Sign-in form pre-filled in development

In a development build of the web app with a development user's email and password configured, the sign-in form SHALL start filled in with them, so submitting it signs in that user. The sign-up form SHALL start empty. A production build SHALL start the sign-in form empty and SHALL NOT contain the configured values.

#### Scenario: Development build

- **GIVEN** a development build of the web app with a development user's email and password configured
- **WHEN** a signed-out visitor opens the sign-in page
- **THEN** the email and password fields hold the configured values
- **AND** submitting the form signs in that user

#### Scenario: Sign-up stays empty

- **GIVEN** a development build of the web app with a development user configured
- **WHEN** a visitor opens the sign-up page
- **THEN** the email and password fields are empty

#### Scenario: Production build

- **GIVEN** a production build of the web app made with a development user configured
- **WHEN** a signed-out visitor opens the sign-in page
- **THEN** the email and password fields are empty
- **AND** the built files do not contain the configured email or password
