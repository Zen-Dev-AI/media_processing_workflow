# Tasks

The order follows the vertical slice (contracts, db, api, web, e2e). There's no contracts or db work: the change reuses `EmailSchema`, the password limits and the `users` table. Checking the app in the browser needs the `dev` stage, which is deployed now. Group 4 needs the `e2e` stage (`pnpm infra:deploy e2e`).

## 1. API

- [x] 1.1 In `apps/api/src/config/env.schema.ts`, add optional `DEV_USER_EMAIL` (`EmailSchema`) and `DEV_USER_PASSWORD` (the `SignUpRequestSchema` length rules), with an empty string treated as unset. Reject the config when only one is set, and when `NODE_ENV` is `production` and either is set, with an error naming both settings (D2). Extend `env.schema.spec.ts`: both unset, both set (email normalized), only one set, an invalid email, a short password, empty strings, and production with either set.
- [x] 1.2 Add `DevUserSeeder` in `apps/api/src/auth/dev-user.seeder.ts`, provided by `AuthModule`. In `onApplicationBootstrap` it does nothing unless `NODE_ENV === 'development'` and both settings are set. Otherwise it looks the email up and, if missing, hashes the password with `PasswordHasher` and calls `UsersRepository.create`, treating a `409` as already existing (D3). Errors propagate (D4). It logs the email and `created` or `already exists`, never the password or hash. Add `dev-user.seeder.spec.ts` with a fake repository and hasher: it creates the user once on an empty store, leaves an existing user (and its hash) unchanged, treats a `409` from `create` as success, does nothing when unset or in `test`, lets a repository error propagate, and keeps the password out of every log call.
- [x] 1.3 Add an integration test alongside the auth tests (using `auth-test-app.factory.ts` on PGlite): with the settings present in development, the app starts and `POST /auth/token` with them answers `200`. Starting it twice leaves one row in `users`.
- [x] 1.4 Add `DEV_USER_EMAIL=` and `DEV_USER_PASSWORD=` with a comment (development only, never in production, how to generate the password) to `apps/api/.env.example`.

## 2. Web

- [ ] 2.1 Declare `VITE_DEV_USER_EMAIL` and `VITE_DEV_USER_PASSWORD` on `ImportMetaEnv`. Add `apps/web/src/lib/dev-user.ts` with `devSignInDefaults()` guarded by `import.meta.env.DEV` (D5), and `dev-user.spec.ts`: it returns the values in development, empty strings when unset, and empty strings when `DEV` is false (stubbing `import.meta.env` with `vi.stubEnv`).
- [ ] 2.2 Make `components/auth-form.tsx` use `devSignInDefaults()` for `defaultValues` in `sign-in` mode only. Sign-up stays empty.
- [ ] 2.3 Add `apps/web/.env.development.local.example`, with both settings empty and a comment explaining they're development only. Check that `.env.development.local` is gitignored (`git check-ignore`).
- [ ] 2.4 Check the production build: with the settings filled in, also copy them temporarily into `apps/web/.env`, run `pnpm --filter @repo/web build`, and confirm neither the email nor the password appears anywhere in the build output (`grep -r`). Remove the temporary copy afterwards.

## 3. Local setup and docs

- [ ] 3.1 Generate a 24-character password (D6) and write `admin@test.com` and the password to `apps/api/.env` (`DEV_USER_*`) and `apps/web/.env.development.local` (`VITE_DEV_USER_*`). Don't commit either file, and confirm with `git status` that neither shows up.
- [ ] 3.2 Document it in `docs/running-locally.md`: a "Development user" part of the auth settings section covering both files, how to generate the password, that an existing account is never updated (to change the password, delete the row or reset the database), that production refuses the settings, and that the deploy change must set `NODE_ENV=production`. Add a troubleshooting row for the production env error and for `relation "users" does not exist` at startup (run `pnpm db:migrate`).
- [ ] 3.3 Check it by hand: with an empty `app_db` (drop and re-create it, then `pnpm db:migrate`), start `pnpm dev`. The API log shows the development user created. Open `http://localhost:3000/sign-in` in the browser pane: the form is pre-filled, submitting it reaches the jobs page, and the sign-up page is empty. Restart the API: the log shows `already exists`.

## 4. End to end

- [ ] 4.1 In `apps/e2e/playwright.config.ts`, set `DEV_USER_EMAIL`, `DEV_USER_PASSWORD`, `VITE_DEV_USER_EMAIL` and `VITE_DEV_USER_PASSWORD` to `''` for the API and web servers (D7), with a comment saying why. There's no new e2e test: the pre-fill and the seeding are development-only behaviors, and the suite deliberately runs without them. They're covered by the unit and integration tests above and the check in 3.3. Say so in `docs/testing.md`.
- [ ] 4.2 Run `pnpm test:e2e` with the `e2e` stage deployed and the local `.env` files filled in. All tests pass, and `app_db_test` has no `admin@test.com` account afterwards.

## 5. Verification

- [ ] 5.1 Run from the repository root: `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`. Then decide with the user whether to destroy the `e2e` stage.

## Workflow follow-up

- Archive the change once verified, syncing the `authentication` delta into `openspec/specs`.
