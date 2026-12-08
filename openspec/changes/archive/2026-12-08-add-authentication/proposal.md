# Proposal

## Why

Anyone who can reach the API can list every job and get a signed upload form; nothing identifies who is using the system. Authentication is the first step of the planned path to a deployed stage (auth, then containerize, a deployed stage and CI/CD): a public deployment cannot go out with an open upload endpoint. NestJS 12 now ships first-party authentication (`@nestjs/authentication`), which fits the project's goal of learning enterprise patterns on the current stack.

The starter template's todos feature is unrelated to media processing, and adding sign-in to it would be wasted work. It is removed in the same change.

## What Changes

- **Users can sign up and sign in with email and password.** Sign-up is open to anyone who can reach the app, with no email verification. A new account is signed in straight away. Sign-in attempts are rate-limited.
- **The API issues JWTs.** Signing in returns a short-lived access token (sent as a bearer token on API calls) and starts a rotating refresh token. Refresh tokens are single-use, stored as hashes in Postgres, and a reused one revokes its whole family. Signing out revokes the refresh token's family.
- **The web app keeps the refresh token out of reach of scripts.** The access token lives only in memory. The refresh token travels in an HttpOnly cookie that only the refresh and sign-out endpoints receive. On page load, and when an access token expires, the web app refreshes silently.
- **Every API route requires a signed-in user** except health checks and the sign-up, sign-in and refresh endpoints. `GET /jobs` and `POST /uploads` answer 401 without a valid access token.
- **The web app has sign-up and sign-in pages, a sign-out control, and a sign-in gate.** Signed-out visitors to the jobs page are sent to sign in, and return to it afterwards.
- **BREAKING: the todos feature is removed**: its API module, contracts, web page and navigation, e2e tests, and the `todos` table (dropped by a migration).
- **The e2e suite signs in.** Tests run as a freshly signed-up user, and new tests cover sign-up, sign-in, sign-out, refresh and the gate.

## Out of Scope

- Authorization: roles, per-user ownership of jobs, and `@nestjs/authorization`. Every signed-in user sees every job, as every visitor does today. Ownership needs the user to travel with the upload to the S3 event, a separate design.
- Email verification, password reset, "Sign in with Google" and other OIDC providers, magic links, passkeys, two-factor authentication and API keys. They need an email sender or third-party setup, and belong with or after the deployed stage.
- Account management: changing email or password, deleting an account, listing sessions.
- Cookie sessions for the web app (the package's default for browsers). This change uses JWTs, as decided in design.md.
- Authenticating the worker or Temporal. They never handle user requests.
- Shared rate-limit storage (Redis) and secret management (a secret manager for the JWT key). Both arrive with the deployed stage; locally the key lives in `apps/api/.env`.
- Hiding which emails have accounts: sign-up answers a duplicate email with 409.

## Capabilities

### New Capabilities

- `authentication`: who may use the system and how they prove it. It covers sign-up, sign-in, access and refresh tokens, sign-out, which API routes require a signed-in user, rate limits on sign-in, and the web app's sign-in pages and gate.

### Modified Capabilities

- `media-ingestion`: "Request an upload" requires a signed-in user; a request without a valid access token is refused with 401.
- `jobs`: "List jobs" requires a signed-in user. "Jobs page" and "Upload form" are available only to signed-in users; signed-out visitors are sent to sign in.

## Impact

- **New dependencies (`apps/api`):** `@nestjs/authentication` and `@nestjs/throttler`. Both are first-party NestJS 12 packages; `@nestjs/authentication` is new (1.0.0, September 2026), so the change starts with a spike to confirm it works with this repo's ESM, TypeScript 7 and Vitest setup.
- **`packages/db`:** new `users` and `refresh_tokens` tables; the `todos` table is dropped. One migration.
- **`packages/contracts`:** new auth schemas (sign-up, sign-in, token response, current user); the todos schemas are removed.
- **`apps/api`:** a new auth module (authentication module setup, the JWT provider, a Drizzle refresh-token store, sign-up, sign-in, refresh, sign-out and current-user endpoints, rate limits), a global sign-in requirement with health and auth routes opted out, cross-origin protection for the web origin, and new env settings (JWT secret, issuer, audience, token lifetimes). The todos module is removed.
- **`apps/web`:** sign-up and sign-in pages, a signed-in gate on the app shell, a sign-out control, an in-memory access token in the shared `ky` client with refresh-and-retry on 401, and `credentials: 'include'` on the auth calls. The todos page and navigation are removed.
- **`apps/e2e`:** a fixture that signs up and signs in through the API for each test (API and page tests), new authentication tests, existing jobs and upload tests updated to run signed in; todos tests removed; the reset fixture truncates the new tables.
- **Unchanged:** the worker, Temporal workflows, the S3 and SQS paths, the CDK stack and the `aws-environments` spec.
- **Docs:** `docs/architecture.md`, `docs/running-locally.md`, `docs/testing.md`, `docs/adding-a-feature.md` (todos is its worked example), `README.md` and `AGENTS.md` lose todos and describe sign-in.
- **Later deployment constraint:** the refresh cookie needs the web app and API on the same site (for example `app.example.com` and `api.example.com`, or one CloudFront domain). design.md records this for the deployed-stage change.
