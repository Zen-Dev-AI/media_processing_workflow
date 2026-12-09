# Proposal

## Why

The jobs page and the job page learn about changes by polling: every open page asks the API for the whole list or the whole job every 2 seconds, even when nothing has changed, and a change can take up to 2 seconds to show. Pushing changes from the API makes the pages update as soon as a job or step changes. It also removes nearly all of the idle requests, which matters before the k6 load tests of the deployed stage.

## What Changes

- **Change notifications from Postgres:** every committed insert or update of a job or step row announces "this job changed", whichever app wrote it (the API creating a job, the worker recording steps, reviews, reconcile). The API listens for these announcements.
- **A signed-in event stream:** `GET /job-events`, a server-sent events stream:
  - It sends a `job-changed` event naming the job, soon after each change.
  - It sends a heartbeat comment at a fixed interval, so idle proxies keep the connection open and the client can tell a dead stream from a quiet one.
  - It ends when the access token used to open it expires; the client then reconnects with a fresh token.
  - Each API instance accepts a limited number of open streams and refuses the rest with 503.
- **The web app follows the stream:**
  - The jobs page and the job page open one shared stream and refetch a job (and the list) when it changes, instead of polling.
  - When the stream drops, both pages fall back to the current 2-second polling and reconnect with backoff.
  - After reconnecting, they refetch once to catch anything missed while disconnected.
  - The pages look and behave as before, only faster to update.
- **Unchanged:** the set-aside events page keeps its own polling, which follows SQS rather than the database.
- **Tests and docs:**
  - Unit tests for the stream, the listener and the client's reconnect logic.
  - Playwright tests showing a job page updates without polling, and still updates when the stream is blocked.
  - The architecture docs explain the flow.

### Out of scope

- Pushing full job data in events (events only say which job changed; pages refetch through the existing endpoints).
- Live updates for the set-aside events page, uploads, or anything other than jobs and their steps.
- Job ownership or per-user filtering of events (single-user project).
- Deployment to AWS (ECS, Aurora, ALB settings) and k6 load tests; the design notes what they will need.
- WebSockets or any client-to-server messages over the stream.

## Capabilities

### New Capabilities

- `job-updates`: how clients are told about job and step changes. Covers the change announcements, the authenticated event stream (its events, heartbeat, expiry and limits), and how the web pages follow it and fall back to polling.

### Modified Capabilities

None. The jobs page and job page requirements already say they refresh without a reload; they do not name a mechanism, so they stay as they are.

## Impact

- **`packages/db`:** a migration adding triggers on `jobs` and `job_steps` that send a Postgres notification with the job id.
- **`packages/contracts`:** the event names and the `job-changed` payload schema.
- **`apps/api`:** a `job-events` module with the listener, behind an interface faked in unit tests, and the SSE controller; one extra Postgres connection per API instance for listening; new env settings for the heartbeat interval and stream limit.
- **`apps/worker`:** no code change; its writes are announced by the triggers.
- **`apps/web`:** a stream client (fetch-based, so it can send the bearer token), a shared subscription hook, and query options that poll only while the stream is down.
- **`apps/e2e`:** new tests for live updates and the polling fallback.
- **Dependencies:** none new; `postgres` (postgres.js) already supports `LISTEN`.
- **Infrastructure:** none in this change.
