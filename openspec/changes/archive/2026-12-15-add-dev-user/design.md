# Design

## Context

- Sign-up (`AuthController.signUp`) hashes the password with `PasswordHasher` from `@nestjs/authentication`, then calls `UsersRepository.create(email, hash)`. A taken email becomes `409 Conflict` (Postgres unique violation `23505`). Emails are normalized by `EmailSchema` in `@repo/contracts/auth` (trim, NFC, lower-case), and passwords must be 8 to 128 characters (`SignUpRequestSchema`).
- The API validates its environment once at startup with `EnvSchema` (`apps/api/src/config/env.schema.ts`). `NODE_ENV` is `development | test | production` and defaults to `development`. `ConfigModule` loads `apps/api/.env`, and variables already in the process environment win over the file.
- The web app's sign-in and sign-up pages share `components/auth-form.tsx`, whose TanStack Form starts with `defaultValues: { email: '', password: '' }`. Config comes from `import.meta.env` (`lib/config.ts`). Vite loads `.env` in every mode, and `.env.development[.local]` only in development mode. Variables already in the process environment win over all of these.
- The e2e suite (`apps/e2e/playwright.config.ts`) starts the API with `pnpm --filter @repo/api start`, so it also reads `apps/api/.env`. It starts the web app with `vite dev`, which is a development build and loads the web `.env` files. Neither sets `NODE_ENV`, so the e2e API runs as `development`.
- `.gitignore` already covers `.env`, `.env.local` and `.env.*.local`.

## Goals / Non-Goals

**Goals:**

- A database reset never costs a sign-up in development, and a development user cannot exist in production.
- The credentials exist only in local, gitignored files.
- The e2e suite behaves exactly as it does today.

**Non-Goals:**

- Making the development user special in any way once it exists. It's an ordinary account with no extra rights or bypass.
- Updating the account's password when the `.env` value changes (see D3).

## Decisions

### D1. Seed on API startup, not with a seed script

The API makes sure the user exists in `onApplicationBootstrap` of a `DevUserSeeder` provider in `AuthModule`. Nest runs that hook during `app.init()`, before `listen()`, so the account exists before the first request.

- _Alternative: a `pnpm db:seed` script._ It's the more common pattern, but it is one more step to remember after every reset, and forgetting it brings back the friction this change removes. A standalone script also can't use Nest's DI to get `PasswordHasher`. It would have to rebuild the hasher's configuration and could drift from how sign-up hashes.
- _Alternative: a SQL seed in a migration._ Migrations run in every environment, and the hash would have to be precomputed and committed. Rejected.
- _Alternative: calling `POST /auth/sign-up` from a script._ It reuses the real code path, but needs the API running first and counts against the sign-up rate limit. It still leaves a manual step.

### D2. Two locks against production: env validation and a `development`-only check

`EnvSchema` gains optional `DEV_USER_EMAIL` and `DEV_USER_PASSWORD`, where an empty string counts as unset. Validation fails when:

- `NODE_ENV` is `production` and either value is set (the error names both settings);
- only one of the two is set;
- the email or password fails the contract rules (`EmailSchema`; the password length from `SignUpRequestSchema`).

The seeder runs only when `NODE_ENV === 'development'` and both values are set. `test` never seeds.

- _Why both:_ `NODE_ENV` defaults to `development`, so a deployment that forgets to set it would otherwise seed. The validation error makes a misconfigured production start fail loudly. The `development` check keeps `test` (unit and integration runs) free of the account.
- _Alternative: check only `NODE_ENV !== 'production'`._ That would seed in `test`. Rejected.

### D3. Create if missing, never update

The seeder looks the email up with `UsersRepository.findCredentialsByEmail`. If an account exists, it logs that and stops. Otherwise it hashes the password with `PasswordHasher.hash` and calls `UsersRepository.create`. A `409` from `create` means another process created the account first (two API instances, or a restart race), and counts as success.

- _Alternative: upsert the password on every start._ That would let a changed `.env` password take effect, but it means every start silently rewrites a credential and pays the hashing cost again. It would also overwrite a password the developer changed through the app. To change it, delete the account or reset the database. The docs say so.

### D4. Startup fails if seeding fails

If the lookup or insert fails (for example, migrations not applied, so `users` does not exist), the error propagates out of `onApplicationBootstrap` and the API exits with it. This only ever happens in development with the settings present, and the API cannot serve sign-ins without the `users` table anyway. Failing at startup shows the real cause (`relation "users" does not exist`) instead of a confusing `401` later.

- _Alternative: log a warning and continue._ It hides a broken setup until sign-in. Rejected.

Logs name the email and whether the account was created or already existed, never the password or its hash.

### D5. Web pre-fill: `.env.development.local` plus an `import.meta.env.DEV` guard

The values live in `apps/web/.env.development.local`, which Vite loads only in development mode, so `vite build` never reads them. A helper `lib/dev-user.ts` returns the sign-in defaults:

```ts
export function devSignInDefaults(): { email: string; password: string } {
  if (!import.meta.env.DEV) return { email: '', password: '' };
  return {
    email: import.meta.env.VITE_DEV_USER_EMAIL ?? '',
    password: import.meta.env.VITE_DEV_USER_PASSWORD ?? '',
  };
}
```

`AuthForm` uses it for `defaultValues` when `mode === 'sign-in'` and keeps empty values for sign-up. The two variables are declared on `ImportMetaEnv`.

- _Why both guards:_ the file choice keeps the values out of a production build even if the guard were removed. The guard keeps the code path dead in production even if someone put the values in the plain `.env`. A production build replaces `import.meta.env.DEV` with `false` and tree-shakes the branch. A task checks the built files for the values.
- _Alternative: the plain `apps/web/.env`._ Vite loads it for `vite build` too, so only the guard would stand between the password and the bundle. Rejected.
- _Alternative: rely on the browser's password manager._ That would work, but it isn't shared across the in-app browser, test browsers and fresh profiles, which is where the friction shows.

### D6. Credentials and where they're written

The email is `admin@test.com`. The `.test` top-level domain is reserved, so it can never be a real mailbox. The password is 24 random characters, generated with `node -e "console.log(require('node:crypto').randomBytes(18).toString('base64url'))"`. It's written to `apps/api/.env` (`DEV_USER_*`) and `apps/web/.env.development.local` (`VITE_DEV_USER_*`), both gitignored. The `.env.example` files and docs show the settings with empty values and the command to generate a password. The real password never appears in a committed file, the docs, or chat.

### D7. The e2e suite blanks the settings

`playwright.config.ts` sets `DEV_USER_EMAIL`, `DEV_USER_PASSWORD`, `VITE_DEV_USER_EMAIL` and `VITE_DEV_USER_PASSWORD` to `''` in the `env` of the API and web servers it starts. Process environment beats the `.env` files for both Nest and Vite, and an empty string counts as unset (D2). Tests keep starting from an empty sign-in form and a database without the account.

- _Alternative: set `NODE_ENV=test` for the e2e API._ That covers the API, but not the web app, and it changes other `NODE_ENV`-dependent behavior in the suite. Rejected as broader than needed.

## Risks / Trade-offs

- [A committed `.env.example` with real values] → Its values stay empty, and a review step checks this before committing.
- [A production deployment that forgets `NODE_ENV=production` while copying a dev `.env`] → The account would be created, since `NODE_ENV` defaults to `development`. The future deploy change must set `NODE_ENV=production` explicitly and pass secrets from its own store, not dev `.env` files. This is noted in docs.
- [A changed `.env` password not taking effect] → This is intended (D3). The docs explain how to reset it.
- [A dev bundle containing the password] → Only on the developer's machine, served from `localhost`. The same value is in the `.env` file next to it.

## Migration Plan

No migration. Existing developers add the four settings locally (documented). Leaving them unset keeps today's behavior. Rollback is deleting the settings or reverting the commit. An existing development user stays an ordinary account.
