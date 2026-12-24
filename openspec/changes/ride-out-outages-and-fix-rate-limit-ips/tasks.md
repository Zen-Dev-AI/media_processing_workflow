# Tasks

## 1. Rate limits

- [x] 1.1 Failing tests over HTTP: two visitors behind the proxies have separate limits, a made-up `X-Forwarded-For` doesn't reset one, and the header is ignored by default.
- [x] 1.2 `TRUSTED_PROXY_HOPS` in the API's environment, applied in `applyHttpSecurity`; 2 on staging.
- [x] 1.3 Docs: `system-design/09`, `dev/architecture.md`, `dev/running-locally.md`, `.env.example`.

## 2. Database outages

- [x] 2.1 Record a replay fixture of a run from before this change.
- [x] 2.2 Failing tests from D6.
- [x] 2.3 `markStepSucceeded`, and best-effort start and error writes.
- [x] 2.4 Probe metadata, captions language and the captions clean-up (D3).
- [x] 2.5 The workflow commands behind `patched('step-success-writes')`.
- [x] 2.6 Docs: outage claims in `system-design/05`, `06`, `10` and `dev/architecture.md`.

## 3. Verification

- [x] 3.1 A 30-second outage in the middle of a step, against a real Postgres.
- [x] 3.2 `pnpm turbo build`, `typecheck`, `lint`, `format:check`, `test`; `openspec validate ride-out-outages-and-fix-rate-limit-ips --strict`.
