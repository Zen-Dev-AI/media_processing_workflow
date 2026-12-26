# authentication Specification

## Purpose

Defines who may use the system and how they prove it: open sign-up with email and password, short-lived access tokens with rotating refresh tokens, sign-out, which API routes require a signed-in user, and the web app's sign-in pages and gate.

## Requirements

### Requirement: Sign up

The system SHALL accept `POST /auth/sign-up` with an email address and a password of 8 to 128 characters, create an account, and respond `201 Created` signed in: with an access token and its lifetime in the body, and a refresh token cookie. Emails SHALL be compared ignoring case and surrounding whitespace. Responses SHALL never contain the password or its hash.

#### Scenario: New account

- **WHEN** a client sends `POST /auth/sign-up` with `ada@example.com` and a valid password
- **THEN** the system responds `201 Created` with an access token, its lifetime in seconds and the account's id and email
- **AND** sets a refresh token cookie
- **AND** the response contains no password or password hash

#### Scenario: Email already has an account

- **GIVEN** an account for `ada@example.com`
- **WHEN** a client signs up with ` Ada@Example.com` and any password
- **THEN** the system responds `409 Conflict` and creates no account

#### Scenario: Invalid sign-up

- **WHEN** a client signs up with a malformed email, or a password shorter than 8 or longer than 128 characters
- **THEN** the system responds `400 Bad Request` with the validation errors and creates no account

### Requirement: Sign in

The system SHALL accept `POST /auth/token` with an email address and password. For a matching account it SHALL respond `200 OK` with an access token and its lifetime, and set a refresh token cookie. A wrong password and an unknown email SHALL get the same `401 Unauthorized` response, so the response does not reveal which emails have accounts.

#### Scenario: Correct credentials

- **GIVEN** an account for `ada@example.com`
- **WHEN** a client sends `POST /auth/token` with that email and its password
- **THEN** the system responds `200 OK` with an access token and its lifetime, and sets a refresh token cookie

#### Scenario: Wrong password or unknown email

- **WHEN** a client signs in with a wrong password for an existing account, or with an email that has no account
- **THEN** both requests get `401 Unauthorized` with the same error message
- **AND** no refresh token cookie is set

### Requirement: Access tokens

The API SHALL accept an access token sent as a bearer token in the `Authorization` header as proof of the signed-in user. Access tokens SHALL expire 15 minutes after they are issued. An expired, malformed or wrongly signed token SHALL be refused with `401 Unauthorized`.

#### Scenario: Valid access token

- **GIVEN** a signed-in user's access token
- **WHEN** a client sends `GET /auth/me` with it as a bearer token
- **THEN** the system responds `200 OK` with that user's id and email

#### Scenario: Expired or tampered access token

- **WHEN** a client calls a protected route with an access token that has expired, or whose signature does not match
- **THEN** the system responds `401 Unauthorized`

### Requirement: Refresh the access token

The system SHALL accept `POST /auth/token/refresh` carrying a refresh token cookie. For a valid refresh token it SHALL respond `200 OK` with a new access token and its lifetime, and replace the cookie with a new refresh token. Each refresh token SHALL work once.

#### Scenario: Refresh with a valid cookie

- **GIVEN** a client that signed in and holds the refresh token cookie
- **WHEN** it sends `POST /auth/token/refresh`
- **THEN** the system responds `200 OK` with a new access token and sets a new refresh token cookie

#### Scenario: No refresh cookie

- **WHEN** a client sends `POST /auth/token/refresh` without a refresh token cookie
- **THEN** the system responds `401 Unauthorized`

### Requirement: Reused refresh tokens end the sign-in

When a refresh token that was already used comes back, the system SHALL refuse it with `401 Unauthorized` and revoke every refresh token descended from the same sign-in, so neither holder can refresh again.

#### Scenario: Stolen refresh token is replayed

- **GIVEN** a refresh token that was used once and replaced by a successor
- **WHEN** a client sends the used token to `POST /auth/token/refresh`
- **THEN** the system responds `401 Unauthorized`
- **AND** a later refresh with the successor also gets `401 Unauthorized`

### Requirement: Sign-ins expire

A sign-in SHALL last at most 7 days. After that, refreshing SHALL fail with `401 Unauthorized`, however recently the refresh token was renewed, and the user has to sign in again.

#### Scenario: Seven days after sign-in

- **GIVEN** a user who signed in more than 7 days ago and has refreshed regularly since
- **WHEN** the client sends `POST /auth/token/refresh`
- **THEN** the system responds `401 Unauthorized`

### Requirement: The refresh token is out of reach of page scripts

The refresh token SHALL be sent only in a cookie that page scripts cannot read (HttpOnly), that the browser sends only to the API's token endpoints and only from the same site (SameSite), and that is marked Secure. It SHALL never appear in a response body.

#### Scenario: Cookie attributes

- **WHEN** a client signs in
- **THEN** the refresh token cookie is HttpOnly, Secure, SameSite and limited to the token endpoints' path
- **AND** the response body contains no refresh token

#### Scenario: Other API calls do not carry it

- **GIVEN** a signed-in browser
- **WHEN** the web app calls `GET /jobs`
- **THEN** the request carries no refresh token cookie

### Requirement: Sign out

The system SHALL accept `POST /auth/token/revoke` carrying a refresh token cookie, revoke every refresh token descended from that sign-in, clear the cookie, and respond `204 No Content`. Signing out without a cookie SHALL also respond `204 No Content`. Access tokens already issued stay valid until they expire.

#### Scenario: Sign out ends the sign-in

- **GIVEN** a signed-in client holding the refresh token cookie
- **WHEN** it sends `POST /auth/token/revoke`
- **THEN** the system responds `204 No Content` and clears the cookie
- **AND** refreshing with the revoked refresh token gets `401 Unauthorized`

### Requirement: Routes require a signed-in user

Every API route SHALL require a valid access token, except the health checks, sign-up, sign-in, refresh and sign-out. A request to a protected route without a valid access token SHALL get `401 Unauthorized` and have no effect.

#### Scenario: Protected route without a token

- **WHEN** a client sends `GET /jobs` or `POST /uploads` without an access token
- **THEN** the system responds `401 Unauthorized`
- **AND** no upload is reserved

#### Scenario: Public routes

- **WHEN** a client without an access token sends `GET /health`
- **THEN** the system responds `200 OK`

### Requirement: Sign-in attempts are rate-limited

The system SHALL refuse further sign-in and sign-up attempts naming the same email from the same client with `429 Too Many Requests` once 5 have been made within 15 minutes, and SHALL keep refusing them until the window passes.

#### Scenario: Password guessing

- **GIVEN** 5 sign-in attempts for `ada@example.com` from one client within 15 minutes
- **WHEN** the client makes a sixth attempt for that email, even with the right password
- **THEN** the system responds `429 Too Many Requests`

### Requirement: Cross-site requests are refused

The system SHALL refuse with `403 Forbidden` any `POST`, `PUT`, `PATCH` or `DELETE` request that a browser sends from a page on an origin other than the web app's, including requests to sign-in, refresh and sign-out.

#### Scenario: Refresh from another website

- **GIVEN** a signed-in browser holding the refresh token cookie
- **WHEN** a page on another origin makes the browser send `POST /auth/token/refresh`
- **THEN** the system responds `403 Forbidden` and the refresh token stays unused

### Requirement: Sign-up and sign-in pages

The web UI SHALL provide a sign-up page and a sign-in page, each with an email and password form, linked to each other. On success the user SHALL be signed in and taken to the page they were trying to reach, or the jobs page. On failure the form SHALL show a short error message and keep the email entered.

#### Scenario: Sign up from the web app

- **WHEN** a visitor fills in the sign-up form with a new email and a valid password and submits it
- **THEN** the visitor is signed in and sees the jobs page

#### Scenario: Wrong password in the web app

- **WHEN** a user submits the sign-in form with a wrong password
- **THEN** the form shows that the email or password is wrong and keeps the email entered

#### Scenario: Email taken in the web app

- **GIVEN** an account for the email entered
- **WHEN** a visitor submits the sign-up form
- **THEN** the form shows that an account with that email already exists

### Requirement: Signed-out visitors are sent to sign in

The web UI SHALL show signed-in pages only to signed-in users. A signed-out visitor opening one SHALL be taken to the sign-in page, and returned to the page they asked for after signing in.

#### Scenario: Opening the jobs page signed out

- **GIVEN** a visitor who is not signed in
- **WHEN** the visitor opens the jobs page
- **THEN** the sign-in page is shown
- **AND** after signing in the visitor sees the jobs page

### Requirement: The web app stays signed in

The web UI SHALL keep a user signed in across page reloads and when the access token expires, without asking for the password again, until the sign-in expires or the user signs out.

#### Scenario: Page reload

- **GIVEN** a signed-in user on the jobs page
- **WHEN** the user reloads the page
- **THEN** the jobs page is shown without a sign-in prompt

#### Scenario: Access token expires during use

- **GIVEN** a signed-in user whose access token has expired
- **WHEN** the jobs page refreshes its job list
- **THEN** the list loads without a sign-in prompt

### Requirement: Sign out from the web app

The web UI SHALL show the signed-in user's email and a sign-out control on every signed-in page. Signing out SHALL end the sign-in and take the user to the sign-in page; reloading afterwards SHALL NOT sign the user back in.

#### Scenario: Sign out

- **GIVEN** a signed-in user on the jobs page
- **WHEN** the user signs out
- **THEN** the sign-in page is shown
- **AND** reloading the page or opening the jobs page shows the sign-in page again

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
