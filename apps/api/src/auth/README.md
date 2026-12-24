# `auth/`

Sign-up, sign-in, and the guard on every other route. It wraps Nest's own `@nestjs/authentication` package: the package issues and checks tokens, and this folder supplies the users, the refresh-token storage and the cookie.

## Files

| File                             | What it does                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `auth.module.ts`                 | Configures the package from env (`JWT_*`, `ACCESS_TOKEN_TTL`, ...)                   |
| `auth.controller.ts`             | The `/auth/*` routes                                                                 |
| `jwt-auth.provider.ts`           | Turns a valid token into the current user                                            |
| `refresh-cookie.ts`              | Sets, reads and clears the refresh cookie                                            |
| `drizzle-refresh-token.store.ts` | Refresh tokens in Postgres: save, spend, revoke                                      |
| `users.repository.ts`            | User rows. The one repository here, since the controller, guard and seeder share it  |
| `dev-user.seeder.ts`             | Creates the [development user](../../../../docs/running-locally.md#development-user) |
| `../throttling/`                 | Rate limits, per IP and per account                                                  |
| `../http-security.ts`            | CORS, CSRF protection, `helmet`, trusted proxies                                     |

Public routes: `/health`, `/health/ready`, `/auth/sign-up` and `/auth/token*`. Everything else needs a bearer token.

## Data flow

```text
POST /auth/sign-up | /auth/token {email, password}
  --> {accessToken, expiresIn, user}  + refresh token in an HttpOnly cookie

GET /jobs, POST /uploads, ...   Authorization: Bearer <accessToken>
  --> global guard: valid JWT and the user still exists, else 401

POST /auth/token/refresh  (cookie)  --> new access token + rotated cookie
POST /auth/token/revoke   (cookie)  --> 204, whole sign-in revoked, cookie cleared
```

## Key code

### Spending a refresh token once

From `drizzle-refresh-token.store.ts`:

```ts
async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
  const spent = await this.db
    .update(refreshTokens)
    .set({ usedAt: at })
    .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.usedAt)))
    .returning({ id: refreshTokens.id });
  return spent.length === 1;
}
```

One `UPDATE` both checks and spends the token. Two refreshes at the same moment can't both match `used_at IS NULL`, so exactly one gets `true`. The other counts as reuse, and the package then revokes the whole family (every token from that sign-in).

### The cookie

From `refresh-cookie.ts`:

```ts
constructor(config: ConfigService<EnvConfig, true>) {
  const secure = config.get('COOKIE_SECURE', { infer: true });
  this.name = secure ? '__Secure-media-refresh' : 'media-refresh';
  this.options = {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: refreshCookiePath(config.get('API_BASE_PATH', { infer: true })),
  };
  this.maxAgeMs =
    durationToSeconds(config.get('REFRESH_TOKEN_TTL', { infer: true })) *
    1000;
}
```

`httpOnly` keeps the token away from scripts, and `path` means only the token routes ever receive it. The path includes `API_BASE_PATH`, because on staging the API lives under `/api`.

### Limiting guesses per account

From `../throttling/throttling.module.ts`:

```ts
{
  name: 'account',
  ttl: ACCOUNT_ATTEMPTS_WINDOW_MS,
  limit: ACCOUNT_ATTEMPTS_LIMIT,
  skipIf: (context) => bodyEmail(context) === undefined,
  getTracker: (req, context) =>
    `${ACCOUNT_TRACKER_PREFIX}${bodyEmail(context)}:${req.ip}`,
},
```

The key is the email plus the IP. The email alone would let anyone lock a stranger out by failing on purpose.

## Not obvious from the code

- **A deleted user is signed out at once.** The guard loads the user on every request, so a valid token for a missing user gets 401.
- **Refresh tokens are stored hashed.** The row id is the token's SHA-256, so a database leak gives no usable tokens.
- **A sign-in ends after 7 days**, however often it refreshes: `ttl` and `absoluteTtl` are the same value.
- **Sign-up reveals that an email is taken** (409). Sign-in doesn't: a wrong password and an unknown email fail the same way.
- **Counters live in this process.** A restart clears them, and each instance counts for itself.
- **`TRUSTED_PROXY_HOPS` must match the real path.** Too low and all visitors share a proxy's IP; too high and a client can invent its own.

## Try it

In `drizzle-refresh-token.store.ts`, drop the `isNull(refreshTokens.usedAt)` condition from `markRefreshTokenUsed`. Predict which tests fail, then run:

```bash
pnpm --filter @repo/api exec vitest run drizzle-refresh-token
```

<details><summary>What happens</summary>

Three tests fail: a token can be spent twice, several parallel refreshes all win, and reuse no longer revokes the family.

</details>

## Related

- Why the design looks like this: [Security](../../../../concepts/09-security.md)
- The browser's half: [`apps/web/src/auth`](../../../web/src/auth/README.md)
