# Tasks

Apply only after `add-staging-stage` is archived. The order follows the vertical slice: contracts, API, web, infra, tests, docs.

## 1. Checks before building

- [ ] 1.1 Add `@aws-sdk/cloudfront-signer` to the API at the same `3.x` line as the other AWS clients, and check from its types that `getSignedCookies` accepts a custom `policy`. If it doesn't, plan the Node `crypto` fallback in design.md D3.
- [ ] 1.2 Check that `aws-cdk-lib` has `S3BucketOrigin.withOriginAccessControl`, `PublicKey`, `KeyGroup` and `trustedKeyGroups` on behaviors, and the `Provider` framework, at the installed version.

## 2. Contracts

- [ ] 2.1 `@repo/contracts/jobs`: add `JobOutputs.hlsMasterUrl` (`z.url().nullable()`), with a refinement that at most one of `hlsMasterPath` and `hlsMasterUrl` is set. Add tests.

## 3. API

- [ ] 3.1 Settings `MEDIA_CDN_URL`, `MEDIA_CDN_KEY_PAIR_ID` and `MEDIA_CDN_PRIVATE_KEY` (a PEM): all or none. Add tests.
- [ ] 3.2 Split `OutputStorage` into `OutputLinks` and the playlist reader. `S3OutputLinks` keeps today's behavior, and the existing tests move with it.
- [ ] 3.3 `CloudFrontOutputLinks`: CDN addresses for every output, `hlsMasterUrl`, and three cookies (policy resource `<url>/jobs/<id>/outputs/*`, 1-hour expiry, the D3 attributes). Unit tests cover the policy JSON, the cookie attributes, and that no cookie is issued when no output exists.
- [ ] 3.4 Bind the implementation by settings. The jobs controller sets the returned cookies on `GET /jobs/:id`. Add controller tests for `Set-Cookie` in CDN mode and none in signed-link mode.

## 4. Web

- [ ] 4.1 The HLS player takes a full address (`hlsMasterUrl`, or `apiUrl + hlsMasterPath`). Check that `hlsAuthorization` sends no token to the CDN address. Add tests.

## 5. Infra (staging only)

- [ ] 5.1 A `MediaSigningKey` construct: the Provider-backed custom resource (generate the key pair, `PutSecretValue`, return the public key), a stack-owned secret, `PublicKey` and `KeyGroup`. The Lambda's log group must match the helper prefix that destroy cleans.
- [ ] 5.2 `WebDistribution`: the `/jobs/*/outputs/*` behavior (OAC media origin, trusted key group, `GET`/`HEAD`, `CACHING_OPTIMIZED`, `SECURITY_HEADERS`), and the media bucket policy for this distribution's ARN on `jobs/*/outputs/*` only.
- [ ] 5.3 `AppServices`: the API's `MEDIA_CDN_URL` and `MEDIA_CDN_KEY_PAIR_ID` environment and the `MEDIA_CDN_PRIVATE_KEY` secret.
- [ ] 5.4 Template tests:
  - the behavior's pattern, key group and cache policy;
  - the bucket policy's resource and `SourceArn`;
  - the API secret is a reference;
  - the local stages have none of it.

## 6. Docs and verification

- [ ] 6.1 Docs:
  - `dev/architecture.md` (the staging delivery path next to the signed-link path);
  - `dev/running-locally.md` (staging: outputs from the CDN; troubleshooting a `403` from expired cookies);
  - `system-design/` (the delivery section and the scaling note on the CDN).
- [ ] 6.2 `pnpm turbo build`, `typecheck`, `lint`, `format:check`, `test`; run e2e on the `e2e` stage (signed-link mode, unchanged).
- [ ] 6.3 Deploy staging and check:
  - a job's thumbnail, preview and HLS stream load from the staging address, with no `Authorization` header on CDN requests;
  - `curl` a segment without the cookies gets `403`, including right after another viewer cached it;
  - job B's files are refused with job A's cookies;
  - after `pnpm infra:destroy staging --force`, the secret and the key group are gone.
- [ ] 6.4 `openspec validate serve-media-through-cloudfront --strict`.
