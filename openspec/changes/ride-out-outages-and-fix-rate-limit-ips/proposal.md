# Proposal

## Why

Two more findings from the code review of the worker and API:

- **A short database outage can fail a job.** Steps write their own start, error and success to Postgres inside the step activity, so those writes use up its 3 to 5 attempts. The thumbnail runs out after 3 seconds, the transcodes after 15 (design, "Measured"). If only the success write fails, a finished transcode is made again.
- **Rate limits on staging use the load balancer's IP.** The API never reads `X-Forwarded-For`, so every visitor looks the same. Five bad sign-ins from anyone lock an email out for everyone.

## What Changes

- A step's success is written by its own status activity, which retries until it succeeds, like the job's other status writes. The step activity's attempts are left for the media work.
- Start and error writes inside the step activity no longer fail it when Postgres can't be reached.
- `TRUSTED_PROXY_HOPS` tells the API how many proxies to look behind for the visitor's IP: 0 by default, 2 on staging. Clients can't change the result with their own `X-Forwarded-For`.

Out of scope:

- Rate-limit counters shared between API instances.
- A secret header proving that a request came through this stage's CloudFront (design D7).
- The web and upload behavior during an outage (UX-16, UX-18).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `media-processing`: a database outage delays a step's record, and never fails the step or repeats finished work.
- `authentication`: rate limits tell clients apart behind proxies and ignore addresses that clients claim.

## Impact

- `apps/worker`: `steps/`, `activities/`, `workflows/process-job.workflow.ts` (new commands behind `patched()`), a replay fixture.
- `apps/api`: `config/`, `http-security.ts`, `main.ts`. `infra`: one environment variable on the API task.
- Docs: `system-design/05`, `06`, `09`, `10`, `dev/architecture.md`, `dev/running-locally.md`.
- The per-IP limits come from the shared starter, so `zen_dev_base_starter` and `zen_dev_mastra` may need the same setting if they are deployed behind a proxy. Not copied here.
