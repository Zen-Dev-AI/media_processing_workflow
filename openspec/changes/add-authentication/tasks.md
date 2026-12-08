# Tasks

The order follows the vertical slice (contracts, db, api, web, e2e), after a spike and the todos removal. Running the app in the browser and the e2e suite need the AWS stages: `pnpm infra:deploy dev` before group 6, `pnpm infra:deploy e2e` before group 7 (both were destroyed after the previous change).

## 1. Spike and dependencies

- [x] 1.1 Run the D11 spike (throwaway code, not committed): in `apps/api`, register `AuthenticationModule` with an `accessToken` option and a `JwtBearerProvider`, issue and refresh a token pair through `TokenService`, set a path-scoped `__Secure-` cookie and read it back on `POST /auth/token/refresh` from a page on `http://localhost:3000` in Chromium, call `app.enableCsrfProtection()` with `trustedOrigins`, and run `authenticationStoreContract` for `refreshTokens` in Vitest on PGlite. Verify the build with TypeScript 7 `tsc`, ESM imports and `nestjs-zod` validation all work; record the findings (token and family lifetime options, cookie reading, CSRF behaviour, contract-suite setup and whether `concurrent: true` is meaningful on PGlite) in design.md D11. If the package does not work with this setup, stop and revisit D1 with the user
- [x] 1.2 Add `@nestjs/authentication` and `@nestjs/throttler` (and `cookie-parser` with its types if the spike found no cookie helper) to `apps/api`, pinned to exact versions; verify `pnpm install` succeeds and `pnpm --filter @repo/api build` passes

## 2. Remove todos

- [x] 2.1 Remove the todos feature from code: `apps/api/src/todos/` and its module import, `packages/contracts/src/todos.ts` and its exports, `apps/web/src/api/todos.ts`, `apps/web/src/pages/todos/`, the Todos links in `app-layout.tsx` and the home page, and `apps/e2e/tests/todos.spec.ts`. Fix tests that referenced todos (for example the exceptions filter spec). Verify `grep -ri todo apps packages --include=*.ts --include=*.tsx` (excluding `dist`, generated route tree and migrations) finds nothing, and `pnpm turbo build typecheck test` pass
- [x] 2.2 Rewrite `docs/adding-a-feature.md` around the jobs feature instead of todos, and remove todos from `README.md`, `AGENTS.md`, `docs/README.md`, `docs/architecture.md`, `docs/running-locally.md` and `docs/testing.md`; verify a search of `docs/`, `README.md` and `AGENTS.md` finds no todos references and every file path the guide names exists

## 3. Contracts

- [x] 3.1 Add `packages/contracts/src/auth.ts`: sign-up and sign-in request schemas (email normalized by trim and lowercase, password 8 to 128 characters), the token response (`accessToken`, `expiresIn`, `user`), and the current-user schema (`id`, `email`); export them from the package. Add unit tests for valid input, normalization, and each rejected case (bad email, 7 and 129 character passwords); verify `pnpm --filter @repo/contracts test` passes

## 4. Database

- [x] 4.1 In `packages/db`, add the `users` table (D7: uuid id, unique normalized email, password hash, created at) and the `refresh_tokens` table (D3 columns, `user_id` referencing `users` with cascade delete, indexes on family id, user id and family expiry), remove `todos`, and generate one migration with `pnpm db:generate`. Update the truncate list in `@repo/db/testing` and `apps/e2e/fixtures/db.fixture.ts` to the new tables. Verify the generated SQL drops `todos` and creates both tables, `pnpm db:migrate` applies it to the dev database, and the db and api unit tests (PGlite) pass

## 5. API

- [x] 5.1 Add the auth settings to the API env schema and `.env.example`: `JWT_SECRET` (required, at least 32 bytes), `JWT_ISSUER` (default `media-api`), `JWT_AUDIENCE` (default `media-web`), `ACCESS_TOKEN_TTL` (default `15m`), `REFRESH_TOKEN_TTL` (default `7d`), `COOKIE_SECURE` (default `true`) and `THROTTLE_LIMIT` (default 600 per minute), with a comment giving the command to generate the secret. Add env-schema unit tests for the secret's minimum length and the defaults; verify they pass and the API refuses to start without `JWT_SECRET`
- [x] 5.2 Add a users repository over `users` (create with a password hash, find by id, find credentials by normalized email; never returns the hash) and a `DrizzleRefreshTokenStore` implementing `RefreshTokenStore` with single conditional statements for spend and revoke, registered through `AuthenticationStorage.registerSource()`. Verify the repository's unit tests pass on PGlite (duplicate email raises a conflict, returned users have no hash) and the package's `authenticationStoreContract` passes for `refreshTokens` (concurrently on real Postgres if the spike found PGlite insufficient)
- [x] 5.3 Add the auth module: `AuthenticationModule.forRoot` with the access-token options from env and the store, a `JwtBearerProvider` whose `validate()` loads the user by `sub`, `@Public()` on the health controller, and `GET /auth/me`. Verify with unit tests (Nest testing module) that `GET /jobs` and `POST /uploads` answer 401 without a token and with an expired or tampered one, succeed with a valid one, that `GET /health` stays public, and that the ingestion consumer still starts
- [x] 5.4 Add the auth controller (D4): `POST /auth/sign-up` (201, 409 on a taken email), `POST /auth/token` (200, one 401 message for a wrong password and an unknown email), `POST /auth/token/refresh` and `POST /auth/token/revoke` reading the `__Secure-media-refresh` cookie, each sign-in-like response setting the cookie (`HttpOnly`, `Secure` unless `COOKIE_SECURE=false`, `SameSite=Strict`, `Path=/auth/token`, `Max-Age` from `REFRESH_TOKEN_TTL`; D11.2) and never putting the refresh token in a body, and revoke clearing it (204). Use the contract schemas with `nestjs-zod`. Verify unit tests cover every scenario in specs/authentication "Sign up", "Sign in", "Refresh the access token", "Reused refresh tokens end the sign-in", "The refresh token is out of reach of page scripts" (cookie attributes) and "Sign out", plus family expiry with a controlled clock
- [ ] 5.5 Add `app.enableCsrfProtection({ trustedOrigins: [CORS_ORIGIN] })` in `main.ts` and the two throttler definitions (D8) with a global `ThrottlerGuard`; return a 429 in the API's error format. Verify unit tests show the sixth sign-in attempt for one email within the window gets 429 while another email still works, and that a POST with `Origin: https://evil.example` gets 403 while one from `CORS_ORIGIN` and one with no `Origin` succeed
- [ ] 5.6 Update `docs/architecture.md` (auth module, request flow with tokens and the refresh cookie, public routes, the users and refresh_tokens tables) and `docs/running-locally.md` (the new `.env` settings, generating `JWT_SECRET`, `COOKIE_SECURE` for non-localhost hosts, troubleshooting for 401, 403 and 429); verify with the dev stage deployed and `pnpm dev` running that the documented `curl` sign-up, `GET /auth/me` and `GET /jobs` commands work as written

## 6. Web app

- [ ] 6.1 Add `src/auth/session.ts` (in-memory access token and user, single-flight `refresh()`, `clear()`), `src/api/auth.ts` (sign-up, sign-in, refresh, sign-out, me; `credentials: 'include'` on the token endpoints only), and the shared `ky` client hooks (bearer header; on 401 refresh once and retry; on refresh failure clear the session and go to sign-in). Verify unit tests (Vitest with a mocked fetch) show concurrent 401s trigger one refresh, a failed refresh clears the session, and non-auth requests do not send credentials
- [ ] 6.2 Add the sign-in and sign-up pages (TanStack Form with the contract schemas; errors for 401, 409, 429 and validation; links to each other; keep the email on failure), a pathless signed-in layout route whose `beforeLoad` refreshes when no token is in memory and otherwise redirects to `/sign-in?redirect=<path>` (in-app paths only), move the jobs page under it, and show the user's email and a sign-out control in the app layout (sign-out clears the query cache). Verify in the browser against the dev stage: sign up, reload stays signed in, sign out and reload shows sign-in, opening `/jobs` signed out returns to `/jobs` after signing in, and an upload still reaches `succeeded`

## 7. End-to-end tests

- [ ] 7.1 Add an e2e auth fixture that signs up a fresh user through the API for each test and provides a signed-in `request` context (bearer header) and a signed-in `page` (via the sign-in page or the refresh cookie); give the e2e API a test `JWT_SECRET` and a high `THROTTLE_LIMIT` in `playwright.config.ts`; update the jobs and uploads tests to use it. Verify `pnpm test:e2e` passes against the `e2e` stage with the existing tests running signed in
- [ ] 7.2 Add `apps/e2e/tests/auth.spec.ts` covering specs/authentication end to end: API sign-up, duplicate email, sign-in failures, refresh and reuse revoking the family, sign-out, protected routes answering 401, the sixth attempt answering 429, a cross-origin POST answering 403, and page flows for sign-up, sign-in errors, the gate with return to `/jobs`, reload staying signed in, and sign-out. Verify the new tests pass and `pnpm test:e2e` passes twice in a row
- [ ] 7.3 Update `docs/testing.md` (the auth fixture, test settings, what the auth tests cover and why rate limits are raised for e2e); verify the documented steps run as written

## 8. Verification

- [ ] 8.1 Run `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`; verify all pass
- [ ] 8.2 With `docker compose up -d --wait` and the `e2e` stage deployed, run `pnpm test:e2e`; verify it passes, then decide with the user whether to destroy the `dev` and `e2e` stages again

## Workflow follow-up

- Archive the change once it is verified, creating the `authentication` main spec and updating `jobs` and `media-ingestion`.
