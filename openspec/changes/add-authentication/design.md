# Design

## Context

See proposal.md for why. The current state that shapes the approach:

- **API (`apps/api`):** NestJS 12.6 on Express. Global `ZodValidationPipe`, `ZodSerializerInterceptor` and `AllExceptionsFilter`. `helmet()` and CORS for `CORS_ORIGIN` with `credentials: true` are set in `main.ts`. pino already redacts the `Authorization` header, cookies and `Set-Cookie`. Routes: health, jobs, uploads, todos. The SQS ingestion consumer runs in the API process but outside any HTTP request.
- **Web (`apps/web`):** TanStack Start in SPA mode on `http://localhost:3000`, calling the API on `http://localhost:3001` through one shared `ky` instance (`src/api/client.ts`). The two origins are the same _site_ (same scheme and host, different ports), so `SameSite` cookies flow between them.
- **Database (`packages/db`):** Drizzle with `jobs` and `todos` tables; unit tests run the real migrations on PGlite (`createTestDb()`).
- **E2E (`apps/e2e`):** Playwright starts its own API, web app and worker, uses `app_db_test`, and resets tables per test. API tests use Playwright's `request` context, which sends no `Origin` header.
- **`@nestjs/authentication` 1.0.0** (first-party, September 2026, no third-party dependencies): a global guard with `@Public()`; credential providers registered with `AuthenticationRegistry` (`JwtBearerProvider` here); `PasswordHasher` (scrypt, constant-time on unknown emails); `TokenService.issue()/refresh()/revoke()` with single-use refresh tokens grouped in families and reuse detection; storage contracts (`RefreshTokenStore`) registered through `AuthenticationStorage.registerSource()`, with a contract test suite (`authenticationStoreContract`). In-memory stores are refused at startup when `NODE_ENV=production`. Rate limiting is left to `@nestjs/throttler`.
- **The package's docs assume cookie sessions for browsers** and bearer tokens for mobile apps. This change uses bearer tokens in the browser (user decision), so the refresh-token cookie handling in D4 is ours, not the package's.

## Goals / Non-Goals

**Goals:**

- A design where the long-lived credential (the refresh token) never reaches page scripts, and the short-lived one (the access token) never reaches storage.
- Authentication state in Postgres from day one, so a later deployed stage with several API instances needs no redesign.
- Sign-in enforced by default: new routes are protected unless explicitly made public.
- Every behaviour in specs/authentication covered by unit or e2e tests, including refresh-token reuse and cross-site refusal.

**Non-Goals:**

- Hardening the in-process rate-limit counters (see Risks).
- Revoking access tokens before they expire. Sign-out ends the refresh family; an access token stolen before then works for up to 15 minutes.
- Supporting browsers that do not treat `http://localhost` as secure for cookies, for local development (see Risks).

## Decisions

### D1. `@nestjs/authentication` for sign-in; no authorization package

The API uses `@nestjs/authentication`: its global guard, `JwtBearerProvider`, `PasswordHasher` and `TokenService`. `@nestjs/authorization` is not added (proposal, Out of Scope).

- **Alternatives:**
  - (a) `@nestjs/passport` with `passport-local` and `passport-jwt`. Mature and widely documented, but refresh-token rotation, reuse detection, constant-time password checks and the store design would all be ours to write and get right.
  - (b) Better Auth through the community adapter `@thallesp/nestjs-better-auth`. Full-featured, but it brings its own schema, routes and session model, the Nest adapter is community-maintained, and it teaches Better Auth more than Nest.
  - (c) Hand-rolled JWT signing with `node:crypto`. The most to learn and the most to get wrong; nothing a reviewer could compare against.
- **Why:** first-party, fits Nest's DI and testing, and ships the hard parts (rotation, reuse detection, hashing) with a documented store contract. The project's goal is enterprise patterns on the current stack.
- **Cost:** the package is two months old, with little community material. Task 1 is a spike (D11).

### D2. JWT bearer access tokens for the web app (not cookie sessions)

The API issues HS256 access tokens through the module's `accessToken` option: 15-minute lifetime, issuer `media-api`, audience `media-web`, secret `JWT_SECRET` (at least 32 bytes) from env. The web app sends them as `Authorization: Bearer`. The provider's `validate()` loads the user by `sub` on every request, so claims carry only the user id (and `amr`), never facts that can change.

- **Alternatives:**
  - (a) The package's `SessionCookieProvider` (its recommended browser setup): an HttpOnly `__Host-sid` cookie, server-side sessions, CSRF protection built in. Simpler and safer for a browser-only client.
  - (b) Asymmetric signing (RS256/EdDSA) so other services can verify without the secret. No other service verifies tokens today.
- **Why:** the user chose JWTs; they are what most SPAs and APIs in industry use, and they keep the API ready for non-browser clients. HS256 is enough with one issuer and one verifier.

### D3. Rotating refresh tokens, kept in Postgres

`TokenService.issue()` starts a refresh-token family at sign-in and sign-up; `refresh()` spends a token and returns its successor and a new access token; a spent token coming back revokes the family; `revoke()` ends it at sign-out. The family lives at most 7 days from sign-in (specs: "Sign-ins expire"): `refreshToken: { ttl: '7d', absoluteTtl: '7d' }` (D11.2). Tokens are opaque and stored as hashes.

A `DrizzleRefreshTokenStore` in the API implements the package's `RefreshTokenStore` against a `refresh_tokens` table (columns as in the package's Drizzle example: id, family id, user id, created/expires/family-expires/used timestamps, revoked flag, claims), registered with `AuthenticationStorage.registerSource({ refreshTokens })`. Every once-only decision (spend, revoke) is a single conditional `UPDATE ... RETURNING`, so it holds with several API instances.

- **Alternatives:**
  - (a) `refreshToken: false`: access tokens only, sign in again on expiry. No store, but either frequent sign-ins or long-lived unrevocable tokens.
  - (b) The package's in-memory store. Lost on every API restart (every `pnpm dev` file save signs everyone out) and refused in production.
- **Why:** rotation with reuse detection is the standard way to make a long-lived browser credential survivable, and the store is the piece that has to be right before a multi-instance deployment.

### D4. The refresh token travels in an HttpOnly cookie that only the token endpoints receive

The package returns the refresh token in the response body. Our auth controller moves it into a cookie and removes it from the body:

```text
 POST /auth/sign-up        { email, password }  -> 201 { accessToken, expiresIn, user }
 POST /auth/token          { email, password }  -> 200 { accessToken, expiresIn, user }
 POST /auth/token/refresh  (cookie)             -> 200 { accessToken, expiresIn, user }
 POST /auth/token/revoke   (cookie)             -> 204, cookie cleared
 GET  /auth/me             (bearer)             -> 200 { id, email }

 every 200/201 above:  Set-Cookie: __Secure-media-refresh=<token>;
                       HttpOnly; Secure; SameSite=Strict; Path=/auth/token;
                       Max-Age=<REFRESH_TOKEN_TTL in seconds>
```

- **`Path=/auth/token`** keeps the cookie off `GET /jobs` and every other call (specs: "Other API calls do not carry it"). It also rules out the `__Host-` prefix, which requires `Path=/`; `__Secure-` still guarantees the cookie was set over a secure connection.
- **`SameSite=Strict`**: the web app and API are same-site, so nothing legitimate is lost.
- **`Secure` on `http://localhost`:** Chromium and Firefox treat localhost as a secure origin. A `COOKIE_SECURE` setting (default true) exists for LAN testing over plain HTTP, mirroring the package's own `cookie.secure` option. Browsers refuse a `__Secure-` cookie that is not `Secure`, so with `COOKIE_SECURE=false` the cookie is named `media-refresh`, without the prefix.
- **Reading the cookie:** Express does not parse cookies and the package exports no helper (D11), so the API adds `cookie-parser`.
- **The web app calls only the auth endpoints with `credentials: 'include'`**, so no other request even asks the browser for cookies.
- **Alternatives:**
  - (a) Both tokens in `localStorage`. Survives reloads with no cookie handling, but any injected script can read a 7-day credential.
  - (b) A backend-for-frontend that holds tokens server-side and gives the browser a session cookie. The most secure SPA pattern, but it is cookie sessions with extra steps (see D2 alternative a).
- **Why:** the refresh token, the one worth stealing, is unreadable to scripts; the access token in memory expires in 15 minutes.

### D5. Cross-site protection on every write

`app.enableCsrfProtection({ trustedOrigins: [CORS_ORIGIN] })` (NestJS 12.1+) refuses cross-origin `POST`/`PUT`/`PATCH`/`DELETE` with 403, judged by `Sec-Fetch-Site`, `Origin` and `Host`. It covers the cookie-carrying refresh and revoke endpoints (the only ones a forged request could abuse), and login CSRF on sign-in and sign-up. Requests with neither `Sec-Fetch-Site` nor `Origin` (curl, Playwright's `request` context) pass, as non-browser clients cannot be driven by another site.

- **Alternatives:** (a) a double-submit CSRF token. Needs a readable cookie or an extra endpoint, and solves the same problem less directly. (b) Rely on `SameSite=Strict` alone. It does not stop same-site attackers (another port on localhost, or a sibling subdomain later).
- **Why:** built into Nest, one line, and it also protects the public routes that have no cookie yet.

### D6. Signed in by default, with explicit public routes

The module's global guard protects every route. `@Public()` marks: `GET /health`, `GET /health/ready`, `POST /auth/sign-up`, `POST /auth/token`, `POST /auth/token/refresh`, `POST /auth/token/revoke`. `JobsController` and `UploadsController` need no change. The SQS consumer is not an HTTP route, so the guard never sees it.

- **Alternative:** `@Authenticate()` on each protected controller. A forgotten decorator would silently publish a route; the default-deny guard makes that mistake visible (a 401 in tests) instead.

### D7. Users table and account rules

`users`: `id uuid` primary key, `email` (stored trimmed, NFC-normalized, lowercased; unique index), `password_hash`, `created_at`. The repository returns users without the hash (as in the package's example), so no route or log can leak it. `refresh_tokens.user_id` references `users.id` with `ON DELETE CASCADE`.

- Sign-up: Zod validates email and password (8–128 characters, NIST SP 800-63B lengths; no composition rules). `PasswordHasher.hash()`, insert; a unique violation becomes 409. Then the same token issue as sign-in, so a new account is signed in.
- Sign-in: `PasswordHasher.verify(password, found?.passwordHash)` runs even for unknown emails, so timing does not reveal accounts; both failures give one 401 message.
- Request and response schemas live in `@repo/contracts` (`auth.ts`), as for every endpoint.
- **Alternatives:** case-sensitive emails (surprising duplicates); a `citext` column (a Postgres extension for one column; normalizing in code is what the package does anyway).

### D8. Rate limits with `@nestjs/throttler`

Two throttler definitions, as in the package's guide, with a global `ThrottlerGuard`:

- `account`: 5 requests per 15 minutes per email + IP, on any request whose body names an `email` (sign-in, sign-up). Specs: "Sign-in attempts are rate-limited".
- `default`: per IP on every route, `THROTTLE_LIMIT` per minute (default 600). The web app polls `GET /jobs` every 2 s and refreshes tokens, so the guide's 100/minute is too tight for a developer with a few tabs; the e2e suite (all from one IP) sets it higher still.
- Counters live in process memory (fine for one local API; see Risks).
- **Alternative:** no rate limit until the deployed stage. Sign-in without one is an open password-guessing endpoint, and the spec requires it.

### D9. Web app: in-memory token, silent refresh, a pathless signed-in route

```text
 src/auth/session.ts      access token + current user in memory; refresh()
                          is single-flight (concurrent 401s share one call)
 src/api/client.ts        beforeRequest: add Authorization
                          afterResponse: on 401 -> refresh() -> retry once;
                          refresh fails -> clear session, go to /sign-in
 src/api/auth.ts          signUp, signIn, refresh, signOut, me
                          (credentials: 'include' on the token endpoints only)
 pages/_signed-in/        pathless layout route; beforeLoad: if no token,
   route.tsx              try refresh(); still none -> redirect to
   jobs/index.tsx         /sign-in?redirect=<path>
 pages/sign-in/, pages/sign-up/   TanStack Form + contract schemas
 components/layouts/app-layout.tsx  user email + sign-out; Todos link removed
```

- On page load nothing is in memory, so the first guarded navigation calls refresh: a reload stays signed in exactly as long as the refresh cookie is valid (specs: "The web app stays signed in").
- The jobs query cache is cleared on sign-out so the next user never sees the previous user's data flash.
- The `redirect` parameter accepts only in-app paths (starting with `/`, not `//`), so the sign-in page cannot be used as an open redirect.
- **Alternatives:** a React context that wraps the whole app and renders a spinner until refresh finishes (blocks public pages too); refreshing on a timer before expiry (more moving parts; refresh-on-401 is enough with a single-flight refresh).

### D10. Removing todos

Remove `apps/api/src/todos/`, `packages/contracts/src/todos.ts` (and its export), the web `pages/todos/` folder, `api/todos.ts`, the nav and home-page links, `apps/e2e/tests/todos.spec.ts`, and `todos` from the truncate lists in `@repo/db/testing` and the e2e db fixture. One Drizzle migration drops `todos` and creates `users` and `refresh_tokens`. `docs/adding-a-feature.md`, which uses todos as its worked example, is rewritten around the jobs and auth code.

- **Alternative:** keep todos and scope them per user. That is authorization (out of scope) for a feature the project does not need.

### D11. Spike first

Before building, a throwaway spike in the API checks against this repo's setup:

1. The package imports and runs under ESM `NodeNext`, compiles with TypeScript 7 `tsc` (no TS JS API), and works with `nestjs-zod` (its examples use class-validator and plain Zod).
2. `TokenService` options: the 15-minute access token, a 7-day family lifetime, and whether a per-token lifetime exists separately.
3. How a controller reads a cookie (a package helper, or `cookie-parser`), and that a path-scoped `__Secure-` cookie set from `:3001` reaches `POST /auth/token/refresh` from a page on `:3000` in Chromium.
4. `app.enableCsrfProtection()` with `trustedOrigins` refuses a cross-origin POST and lets the web app's through.
5. `authenticationStoreContract` runs in Vitest against PGlite for the `refreshTokens` contract, and what `concurrent: true` needs.

Results go into this design (as in the previous change's D12). If the package fails 1, stop and revisit D1 with the user.

**Spike results (task 1.1, 2026-12-08, `@nestjs/authentication` 1.0.0, NestJS 12.6.3, TypeScript 7.0.2):** all five checks passed.

1. **Toolchain:** the package is ESM with an `exports` map (`.` and `./testing`); it imports under `NodeNext` and the API compiles with plain `tsc` 7 unchanged. Its global guard and `@Public()` work alongside the global `ZodValidationPipe`: a `nestjs-zod` DTO on the sign-up body gave the usual 400 with Zod issues. The module maps its own errors to 401 (`malformed authorization header`, `malformed token`, `Refresh token reused`, `Refresh token invalid`) with `WWW-Authenticate: Bearer realm="api"`; `PasswordHasher.verify(password, undefined)` returns false for unknown emails.
   - **Zod 4 finding for the contracts:** `z.email().trim().toLowerCase()` validates _before_ trimming, so `" Ada@Example.com "` is rejected. Use `z.string().trim().toLowerCase().pipe(z.email())`.
2. **Lifetimes:** `accessToken.ttl` (default `15m`) sets the JWT `exp`. Refresh tokens have two options: `refreshToken.ttl`, one token's lifetime (default `30d`), and `refreshToken.absoluteTtl`, the family's limit however often it rotates (default `90d`). Both are set to `7d`. `issue()` and `refresh()` return `{ accessToken, expiresIn, refreshToken }`; the family's expiry is not returned, so the cookie's `Max-Age` is the refresh `ttl` (7 days) and the server enforces the family limit. The JWT carries `iss`, `aud`, `sub`, `jti`, `amr`, `iat`, `exp` (HS256).
3. **Cookie:** the package exports no cookie helper (only the `CookieAttributes` type), so the API adds `cookie-parser` to read it; Express's `res.cookie()` (with `@Res({ passthrough: true })`) writes it. In Playwright's Chromium, a page on another `localhost` port signed up with `credentials: 'include'`: `document.cookie` stayed empty, the cookie was stored as `__Secure-media-refresh`, `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/auth/token`, it reached refresh (200, then 200 again after rotation), was not sent to `/jobs`, and revoke (204) made the next refresh 401. Replaying a rotated token gave `Refresh token reused`, and the successor then got `Refresh token invalid` (the family was revoked).
4. **CSRF:** `app.enableCsrfProtection({ trustedOrigins })` refused `Origin: https://evil.example` and an untrusted `http://localhost:4000` with 403, let the trusted web origin through, and let requests without `Origin` (curl, Playwright `request`) through. A request from `:3000` to `:3001` is `Sec-Fetch-Site: same-site`, not `same-origin`, so the web origin **must** be in `trustedOrigins`. A forged `no-cors` refresh from another site (`127.0.0.1`) left the token unused.
5. **Store contract:** `authenticationStoreContract` (from `@nestjs/authentication/testing`) gives 5 `refreshTokens` cases with `concurrent: true`, and runs as Vitest `it()` cases. A raw-SQL store with conditional `UPDATE ... RETURNING` passed on both PGlite and the docker Postgres. A deliberately racy read-then-write `markRefreshTokenUsed()` failed the two concurrency cases on **both**, so PGlite does exercise the races that matter here (statements interleave at each `await`); unit tests on PGlite are enough.
   - `apps/api` does not depend on `drizzle-orm` directly: the `refresh_tokens` table belongs in `@repo/db`'s schema, and the store uses the query helpers `@repo/db` re-exports.

## Failure modes

| Situation                                     | What happens                                                                         | What the user sees                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------- |
| Access token expires                          | API answers 401; `ky` refreshes once and retries                                     | Nothing                                             |
| Refresh token expired, revoked or reused      | Refresh answers 401; the web app clears its session                                  | Sign-in page, then back to the page they were on    |
| Two tabs refresh at once with the same cookie | Browser sends the same token twice; the second is a reuse and revokes the family     | Both tabs are sent to sign in. Accepted (see Risks) |
| Wrong email or password                       | 401, one message for both                                                            | "Email or password is wrong"                        |
| Too many attempts                             | 429 from the throttler                                                               | "Too many attempts, try again later"                |
| Email taken at sign-up                        | 409                                                                                  | "An account with this email already exists"         |
| Postgres down during sign-in or refresh       | 500 through `AllExceptionsFilter`; nothing half-written (each step is one statement) | Generic error; retry                                |
| `JWT_SECRET` missing or shorter than 32 bytes | Env validation fails; the API does not start                                         | Startup error naming the variable                   |
| Cross-site POST                               | 403 from CSRF protection                                                             | Not visible to the real user                        |

Nothing in jobs or ingestion is retried differently: an upload request without a valid token simply never reserves a job.

## Risks / Trade-offs

- **[A two-month-old package]** APIs may change in 1.x; little community help. → Spike first (D11); pin the version; keep package usage behind our own auth module so a swap touches one folder.
- **[Two tabs refreshing simultaneously look like a reuse]** The second request carries an already-spent token and revokes the family. → The single-flight refresh covers one tab. Cross-tab, accept it for now (rare at a 15-minute access lifetime); a `BroadcastChannel` lock is a known follow-up if it shows up in practice.
- **[In-memory throttler counters]** Reset on restart, per process. → Fine locally; the deployed stage needs shared storage (Redis/ElastiCache), recorded in "Later: deployment".
- **[Sign-up reveals registered emails (409)]** → Accepted for open sign-up without email; the fix (always answer 201 and email the owner) needs an email sender.
- **[Access tokens survive sign-out for up to 15 minutes]** → Short lifetime; a deny-list is not worth it at this scale.
- **[`Secure` cookies on plain HTTP]** Safari/WebKit historically drop them on `http://localhost`. → The e2e suite uses Chromium; `COOKIE_SECURE=false` for other local setups; docs say so.
- **[PGlite may not exercise the store's concurrency]** Resolved by the spike (D11.5): a racy store fails the concurrency cases on PGlite as it does on Postgres.
- **[E2E makes many requests from one IP]** → `THROTTLE_LIMIT` raised in the e2e API config; each test signs up a fresh email, so the per-account limit never trips except in its own test.

## Migration Plan

- One Drizzle migration drops `todos` and creates `users` and `refresh_tokens`. Existing jobs are untouched; they have no owner and stay visible to every signed-in user.
- Developers add `JWT_SECRET` (and optionally the other auth settings) to `apps/api/.env`; `.env.example` documents them with a command to generate the secret. `pnpm db:migrate` applies the migration.
- Rollback: revert the commits and run the previous migration set on a fresh database (Drizzle has no down-migrations); the todos data is not worth preserving.

## Later: deployment

Constraints this change puts on the deployed-stage change:

- **Same site for web and API** (for the `SameSite=Strict` refresh cookie): `app.<domain>` and `api.<domain>`, or one CloudFront distribution routing `/api/*` to the API. `CORS_ORIGIN` and the CSRF `trustedOrigins` become the public web origin.
- **HTTPS everywhere** (`Secure` cookie); leave `COOKIE_SECURE` on.
- **`JWT_SECRET` in a secret manager** (Secrets Manager or SSM SecureString), read by the API task role; rotate by redeploying (all access tokens expire within 15 minutes; refresh tokens are opaque and unaffected).
- **Shared throttler storage** (Redis) and `trust proxy` behind the load balancer, so limits count per real client IP across instances.
- **`NODE_ENV=production`** so the package refuses to start without the Postgres refresh-token store.
