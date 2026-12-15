# Proposal

## Why

Signing in locally has friction. Every database reset (a new Docker volume, a fresh clone, a wiped `app_db`) deletes the account, so the developer has to sign up again. After signing out, or once a sign-in expires, they have to type the email and password again. The app has one user (the owner), so a known local account costs nothing in realism and saves time on every run.

## What Changes

- **The API creates a development user on startup:** when `NODE_ENV` is `development` and `DEV_USER_EMAIL` and `DEV_USER_PASSWORD` are set in `apps/api/.env`, the API makes sure an account with that email exists. It hashes the password the same way sign-up does, and leaves an existing account untouched. A database reset no longer loses the account.
- **The API refuses to start in production with these settings:** if `NODE_ENV` is `production` and either `DEV_USER_*` setting is non-empty, env validation fails.
- **The web sign-in form is pre-filled in development:** in dev builds, the sign-in form starts with `VITE_DEV_USER_EMAIL` and `VITE_DEV_USER_PASSWORD` from `apps/web/.env`. Production builds contain neither the code nor the values. The sign-up form stays empty.
- **Credentials live only in gitignored `.env` files:** the local account is `admin@test.com` with a randomly generated password. The `.env.example` files list the settings with empty values, and `docs/running-locally.md` explains them.
- **The e2e suite opts out:** the Playwright config blanks these settings for the API and web app it starts, so tests keep starting from an empty form and a database without the development user.

Out of scope:

- Any account created without a matching `.env` setting, or any hardcoded credentials in source.
- Seeding jobs, uploads or other sample data.
- Several development users or roles; the app has one user.
- Skipping sign-in entirely (an auth bypass) in development.
- Changing how long sign-ins last.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `authentication`: adds "Development user", which covers creating the account on API startup and the production guard, and "Sign-in form pre-filled in development".

## Impact

- **API:** `env.schema.ts` gains optional `DEV_USER_EMAIL` and `DEV_USER_PASSWORD` and rejects them in production. A new `DevUserSeeder` in `apps/api/src/auth/` runs at application bootstrap using `UsersRepository` and `PasswordHasher`.
- **Web:** `components/auth-form.tsx` takes its sign-in default values from a helper in `lib/` that reads `import.meta.env` only when `import.meta.env.DEV` is true.
- **E2E:** `apps/e2e/playwright.config.ts` sets the four settings to empty for the servers it starts.
- **Config and docs:** `apps/api/.env.example`, `apps/web/.env.example`, the local `.env` files (not committed), and `docs/running-locally.md`.
- No database migration, contract change or new dependency.
