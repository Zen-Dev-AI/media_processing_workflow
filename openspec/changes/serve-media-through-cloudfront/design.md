# Design

## Context

- **Delivery today** (`add-processing-pipeline` D7):
  - `JobsService.outputLinks` signs S3 `GET` links for the thumbnail and preview (1 hour);
  - it returns `hlsMasterPath`, an API route;
  - `HlsPlaylistsService` serves the master playlist as stored, and rewrites each rendition playlist so every segment is a signed S3 link;
  - the web player sends the bearer token only to API addresses (`hls-auth.ts`).
- **Staging** (`add-staging-stage`):
  - one CloudFront distribution: the S3 web bucket for `/*` (with an SPA rewrite) and the ALB for `/api/*`;
  - the media bucket is private, with CORS `GET` from the web origin.
- **Local stages** have no CloudFront, and the web app runs on `localhost`.

Facts from AWS's docs (checked 2026-12-21):

- Custom-policy signed cookies are `CloudFront-Policy`, `CloudFront-Signature` and `CloudFront-Key-Pair-Id`, and the policy's `Resource` may end in `*`.
- Trusted key groups take RSA-2048 or ECDSA-256 public keys, in PEM.
- Origin access control lets the bucket policy admit `cloudfront.amazonaws.com` for one distribution's ARN.

## Goals / Non-Goals

**Goals:**

- Staging serves every job output from its own address, with one cookie per job and edge caching.
- The API stops reading and rewriting playlists in staging.
- Local stages keep working unchanged.
- The signing key lives and dies with the stack.

**Non-Goals:**

- CloudFront for `dev` and `e2e`.
- Key rotation tooling.
- Removing the API playlist routes.

## Decisions

### D1. A `/jobs/*/outputs/*` behavior on the staging distribution

- **The path matches the bucket keys** (`jobs/<id>/outputs/...`), so no URI rewrite is needed. That avoids the question the docs leave open: whether CloudFront checks a signature before or after a viewer-request function changes the path.
- **No clash with the web app:** the SPA's job page is `/jobs/<id>`, and it has no route under `/jobs/<id>/outputs/`, so the pattern only ever matches media. CloudFront tries the path-pattern behaviors in order before falling back to the default `/*` behavior, and the SPA rewrite function isn't attached to it.
- **Behavior settings:**
  - origin: the media bucket through **origin access control**;
  - `trustedKeyGroups: [stage key group]`;
  - `GET` and `HEAD` only, `REDIRECT_TO_HTTPS`;
  - `CACHING_OPTIMIZED`: cookies aren't part of the cache key. CloudFront is expected to check the signature before serving from the cache, which task 6.3 proves;
  - the `SECURITY_HEADERS` response policy, as on the default behavior.
- **Media bucket policy:** `s3:GetObject` on `jobs/*/outputs/*` for `cloudfront.amazonaws.com`, with `AWS:SourceArn` set to this distribution. Sources and analysis files stay unreachable.
- **Alternative: a `/media/*` prefix stripped by a CloudFront Function.** Rejected because of the open ordering question above, and it buys nothing.

### D2. The signing key is generated inside the stack

- **A custom resource** (a small Node Lambda through the CDK Provider framework):
  - generates an RSA-2048 key pair with `crypto.generateKeyPairSync`;
  - writes the private key PEM into a stack-owned `Secret` with `PutSecretValue`;
  - returns only the public key PEM.
- **Wiring:** `cloudfront.PublicKey` takes the public key, a `KeyGroup` holds it, and the behavior trusts the group.
- **The API task** gets `MEDIA_CDN_PRIVATE_KEY` as an ECS secret, plus `MEDIA_CDN_KEY_PAIR_ID` (the public key's ID) and `MEDIA_CDN_URL` (the distribution's address) as plain environment.
- **Rotating** means changing the custom resource's `generation` property and redeploying.
- **Removal:** destroying the stack deletes all of it. The Lambda's log group follows the existing helper prefix, so destroy's cleanup removes it.
- **Alternative: the deploy script generates the key and passes the public key as context.** Rejected: it puts state outside the stack, and destroy would have to clean it up.
- **Alternative: a key committed or kept in `.env`.** Never: it's a secret.

### D3. Cookies are issued with the job

- **`CloudFrontOutputLinks.forJob(job)`** returns the CDN addresses and three cookies:
  - signed with `getSignedCookies` from `@aws-sdk/cloudfront-signer`, using a custom policy on `${MEDIA_CDN_URL}/jobs/<id>/outputs/*` that expires in `OUTPUT_LINK_TTL_SECONDS` (1 hour);
  - each set with `Path=/jobs/<id>/outputs/`, `Max-Age=3600`, `Secure`, `HttpOnly` and `SameSite=Strict`.
- **The controller** sets them on the `GET /jobs/:id` response. The service returns them, and the controller writes `Set-Cookie`, so the service stays HTTP-agnostic.
- **Why this works same-site:** the API runs at `/api` on the same origin as the media, and a cookie's `Path` may name any path on the host.
  - The browser sends the cookies on `<img>`, `<video>`, `<track>` and hls.js requests, because they're same-site.
  - They're `HttpOnly`, so page scripts can't read them.
  - Their `Path` means they never travel with API calls.
- **Freshness:** the job page fetches the job again on every live update, and again on reload, which renews the cookies. A page left open for over an hour without updates needs a reload (spec "Cookie expires").
- **Why not cookies on a separate endpoint:** `GET /jobs/:id` is already the moment the page asks for links, and one round trip keeps it simple.

### D4. One links interface, two modes

- **`OutputStorage`** splits into `OutputLinks` (`forJob(job, succeededSteps) → { outputs, cookies }`) and the playlist reader the API routes still use.
  - **`S3OutputLinks`** is today's behavior: signed links, `hlsMasterPath`, no cookies.
  - **`CloudFrontOutputLinks`** returns `${MEDIA_CDN_URL}/jobs/<id>/outputs/...` for every output and `hlsMasterUrl` instead of `hlsMasterPath`, plus the cookies.
- **Mode selection:** the module binds the CloudFront implementation when all three `MEDIA_CDN_*` settings are set. Env validation rejects a partial set.
- **Contract:** `hlsMasterUrl: z.url().nullable()` is added, and exactly one of `hlsMasterPath` and `hlsMasterUrl` is non-null when the stream exists. The web player builds its address from whichever is present. `hls-auth.ts` already sends the bearer token only to API addresses, so CDN requests carry none.

### D5. What stays the same locally

`dev` and `e2e` have no `MEDIA_CDN_*` settings, so they use `S3OutputLinks`, the API playlist routes and the bucket's CORS, unchanged. The e2e suite therefore covers the signed-link mode only. The CDN mode is checked by unit tests (cookie attributes, policy resource and expiry, link shapes), infra template tests, and the staging walkthrough.

## Failure modes

| What fails                       | What happens                                                                                                                 |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Cookie expired                   | The CDN returns `403`. hls.js reports a network error and the player shows its error state. A reload renews the cookie.      |
| Wrong or rotated key             | Every CDN request returns `403`. The walkthrough check in task 6.3 catches it.                                               |
| Custom resource fails at deploy  | The stack rolls back, and nothing is half-created.                                                                           |
| Signed cookie on a cached object | CloudFront still checks it, so a cached segment is never served without a signature (spec "CDN request without the cookie"). |

## Risks / Trade-offs

- **[Unverified] `getSignedCookies` with a custom `policy`** in the current `@aws-sdk/cloudfront-signer`. Task 1.1 checks its types. The fallback is building the policy, base64 and signature with Node's `crypto` (a few lines, well documented).
- **[Unverified] signature checks on cached objects.** Task 6.3 proves it in staging with `curl`, with and without the cookies.
- **Third-party cookie rules don't apply,** because everything is one site. That's the reason the local stages don't attempt it.
- **Two delivery modes** means two code paths to keep correct. The interface and unit tests contain that, and the signed-link mode stays covered end to end by e2e.

## Migration Plan

1. Apply after `add-staging-stage` is archived. Deploy staging (`pnpm infra:deploy staging`). The web build and the API pick up the new settings.
2. Rollback: remove the `MEDIA_CDN_*` settings from the API task. The API falls back to signed links, which still work because the bucket's CORS and the API's S3 permissions are unchanged.

## Open Questions

None. Tasks 1.1 and 6.3 settle the two unverified points.
