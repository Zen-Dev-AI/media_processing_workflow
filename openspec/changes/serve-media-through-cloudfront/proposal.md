# Proposal

> **Parked on 2026-12-26:** CloudFront playback isn't needed for a project that isn't running in production, and the project is complete.

## Why

Job outputs reach the browser straight from S3 through signed links. For HLS, the API reads every rendition playlist from S3 and rewrites each segment line into its own signed link, because a relative segment URI would lose the signature. That costs a storage read, plus 100 or more signatures, on every playlist request. The segments are never cached, so every viewer pulls every byte from the bucket in one region.

Production video platforms serve outputs through a CDN instead. One signed cookie, scoped to the job, authorizes every file under it. Playlists are served as stored, and segments are cached at edge locations near viewers. Staging already has a CloudFront distribution in front of the app, so the change fits there with no new address.

## What Changes

- **Staging serves job outputs through its CloudFront distribution:**
  - a new `/jobs/*/outputs/*` behavior reads the media bucket through origin access control;
  - it requires a CloudFront signature from the stage's trusted key group;
  - it caches with the standard optimized policy.
- **Signed cookies from the API:**
  - In staging, `GET /jobs/:id` sets three CloudFront cookies (`CloudFront-Policy`, `CloudFront-Signature`, `CloudFront-Key-Pair-Id`).
  - Their custom policy allows `https://<address>/jobs/<id>/outputs/*` for 1 hour.
  - They're scoped by `Path` to that job's outputs, and marked `Secure`, `HttpOnly` and `SameSite=Strict`.
  - The response's output links become addresses on the same origin, which need no signature of their own.
- **Players:**
  - The HLS player loads the master playlist straight from the CDN with no `Authorization` header; the browser sends the cookies.
  - Preview, thumbnail and captions links work the same way.
- **The signing key:**
  - a custom resource in the stack generates an RSA-2048 key pair at deploy time;
  - the private key goes into a stack-owned Secrets Manager secret, which reaches the API task as an ECS secret;
  - the public key becomes the distribution's trusted key group;
  - destroying the stage removes all of it.
- **Local stages are unchanged.** `dev` and `e2e` have no CloudFront, and the web app's origin (`localhost`) is a different site from `cloudfront.net`, so a cookie wouldn't be sent there. They keep S3 signed links and the API's playlist rewriting. The API picks the mode from its settings, behind one `OutputLinks` interface.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `media-processing`: outputs are delivered through short-lived signed links **or** a short-lived signed cookie scoped to the job, and HLS playback may come from the CDN with playlists served as stored.
- `aws-environments`: stored files may also be read by the stage's CDN, for requests that carry a valid signature.
- `deployed-stage`: staging serves job outputs from its public address, cached at the edge.

## Impact

- **Depends on `add-staging-stage`** being archived: its `deployed-stage` capability gains a requirement here.
- **Contracts:** `JobOutputs.hlsMasterUrl` (absolute address, set only in CDN mode) beside `hlsMasterPath` (API route, set only in signed-link mode).
- **API:**
  - `OutputStorage`'s link half becomes an `OutputLinks` interface: `S3OutputLinks` (today's behavior) and `CloudFrontOutputLinks` (cookies plus CDN addresses);
  - the jobs controller sets the cookies the service returns;
  - settings `MEDIA_CDN_URL` and `MEDIA_CDN_KEY_PAIR_ID`, and the secret `MEDIA_CDN_PRIVATE_KEY`, all or none;
  - new dependency `@aws-sdk/cloudfront-signer`.
- **Web:** the HLS player takes a full address. It sends the bearer token only to the API, as `hls-auth.ts` already does.
- **Infra (staging only):**
  - the key-pair custom resource and secret, `PublicKey` and `KeyGroup`;
  - the media behavior, the media bucket's policy for the distribution;
  - the API task's new environment and secret.
- **Out of scope:**
  - CloudFront for `dev` and `e2e`;
  - signed URLs with wildcard policies;
  - key rotation beyond redeploying with a new key generation;
  - removing the API playlist routes, which local stages still use.
