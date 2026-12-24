# `auth/`

Who is signed in, in the browser. The access token lives in memory only, and a reload gets a new one from the refresh cookie, which scripts can't read.

## Files

| File                            | What it does                                                  |
| ------------------------------- | ------------------------------------------------------------- |
| `session.ts`                    | The token and user, in memory, and the shared refresh         |
| `redirect.ts`                   | Allows a sign-in redirect only to a path inside this app      |
| `../api/client.ts`              | Adds the token to each request; on 401, refreshes and retries |
| `../pages/_signed-in/route.tsx` | Sends signed-out visitors to the sign-in page                 |

## Data flow

```text
reload --> no token in memory --> POST /auth/token/refresh (cookie) --> token
                                        | fails
                                        v
                                  /sign-in?redirect=/jobs

request --> 401 --> session.refresh() --> retry once with the new token
```

## Key code

### One refresh for everyone

From `session.ts`:

```ts
refresh(): Promise<boolean> {
  pendingRefresh ??= refreshTokens()
    .then((tokens) => {
      session.start(tokens);
      return true;
    })
    .catch(() => {
      session.clear();
      return false;
    })
    .finally(() => {
      pendingRefresh = null;
    });
  return pendingRefresh;
},
```

A page can send several requests at once, and all of them get 401 when the token expires. Each refresh spends the cookie's token, so a second one would count as reuse and end the sign-in. `??=` makes them share one.

### Skipping a needless refresh

From `../api/client.ts`:

```ts
const sentToken = request.headers.get('authorization');
// Another request may already have refreshed since this one left.
const current = session.accessToken;
const refreshed =
  current && `Bearer ${current}` !== sentToken
    ? true
    : await session.refresh();
```

If the token in memory already differs from the one this request sent, another request has refreshed. Retrying is enough.

## Not obvious from the code

- **Sharing works within a tab only.** Two tabs refreshing at the same instant still look like token reuse, and both end up signed out. That's accepted here.
- **`localStorage` is avoided on purpose.** Any script on the page could read it.
- **`safeRedirect` rejects `//evil.example`**, which starts with `/` but leaves the site.

## Try it

In `session.ts`, change `pendingRefresh ??=` to `pendingRefresh =`. What happens to a page that loads three things at once? Then run:

```bash
pnpm --filter @repo/web exec vitest run src/api/client
```

<details><summary>What happens</summary>

Two tests fail: three concurrent 401s now send three refreshes instead of one. Against the real API, that would sign the user out.

</details>

## Related

- The idea: [Security](../../../../concepts/09-security.md)
- The API's half: [`apps/api/src/auth`](../../../api/src/auth/README.md)
