# Tasks

## 1. Contracts and database

- [x] 1.1 Add `packages/contracts/src/job-events.ts` (event names `job-changed` and `resync`, `JobChangedEventSchema` with `jobId: z.uuid()`), export it and add the `./job-events` subpath; unit-test the schema (valid id, malformed id). Verify with `pnpm --filter @repo/contracts test`.
- [x] 1.2 Add a Drizzle custom migration (`drizzle-kit generate --custom`) creating `notify_job_changed()` and `AFTER INSERT OR UPDATE ... FOR EACH ROW` triggers on `jobs` and `job_steps` that call `pg_notify('job_changed', <job id>)` (D2), with a comment explaining why. Unit-test against PGlite (`createTestDb()` and `client.listen`): inserting or updating a job notifies with its id; updating a step notifies with its job's id; a guarded update that matches no row sends nothing. Apply with `pnpm db:migrate` and check `\df notify_job_changed` in psql.

## 2. API: change feed and event stream

- [x] 2.1 Add `apps/api/src/job-events/job-change-feed.ts` (`JobChangeFeed`, `JOB_CHANGE_FEED`, feed event type) and `postgres-job-change-feed.ts` (a dedicated one-connection listener from `createNotificationListener()` in `@repo/db`, `listen` on module init, `resync` on every re-listen after the first, close on shutdown; D3), plus `fake-job-change-feed.factory.ts` for tests. Unit-test the resync logic with a stubbed listener. Verify the real listener by hand: an `UPDATE jobs` on the local database reaches it as one notification.
- [x] 2.2 Make the verified token's `exp` available to the stream handler. No guard change is needed: `@nestjs/authentication`'s `JwtBearerProvider` already returns the verified claims as the session, read with `@CurrentSession()`; D7 records this, and the controller tests in 2.4 cover it.
- [x] 2.3 Add `JobEventStreams` (open-stream count against `JOB_EVENTS_MAX_STREAMS`, SSE formatting of `job-changed`, `resync` and heartbeat comments, heartbeat timer, end at token expiry; D4, D6, D7) and add `JOB_EVENTS_MAX_STREAMS` (default 100) and `JOB_EVENTS_HEARTBEAT_MS` (default 15000) to the env schema and test envs. Unit-test with the fake feed and fake timers: events are written in SSE format, heartbeats arrive on schedule, the stream ends at `exp`, the limit refuses one more and frees a slot on close, and closing unsubscribes and clears timers.
- [x] 2.4 Add `JobEventsController` (`GET /job-events`, raw response, 503 in the API's error format at the limit, headers from D4) and `JobEventsModule` registered in `app.module.ts`. Unit/HTTP tests: 401 without a token, `text/event-stream` with a token, a fake-feed event arrives on the open response, 503 at the limit. Verify with `curl -N -H "Authorization: Bearer <token>" localhost:3001/job-events` while uploading a file.
- [x] 2.5 Document the flow in `docs/architecture.md` (triggers, listener, stream, resync, limits, the later-deployment notes from D3) and the new env settings in `docs/running-locally.md`.

## 3. Web: stream client and pages

- [x] 3.1 Add an SSE text parser (`apps/web/src/api/sse.ts`: chunks in, `{ event, data }` out; comments, multi-line data, split chunks, `\r\n`) with unit tests.
- [x] 3.2 Add `apps/web/src/api/job-events.ts`: a fetch-based stream with the bearer token, parsing events with `@repo/contracts/job-events`; reference-counted sharing; state via `useSyncExternalStore`; 401 refresh then reconnect; backoff 1-30 s with jitter, reset after an open; a 45 s silence watchdog (D9). Unit-test the backoff schedule and the reconnect and watchdog logic with fake timers and a stubbed `fetch`.
- [x] 3.3 Add `useJobEventStream()`, which on `job-changed` invalidates the jobs list and that job's detail, batched for 250 ms with `cancelRefetch: false`, and on `resync` or a reopen invalidates all job queries (D5, D8). Make `jobsQueryOptions` and `jobDetailQueryOptions` take the stream state, polling only while it is not open. Unit-test the refetch-interval functions and the batching.
- [x] 3.4 Use the hook on the jobs page and the job page. Check in the browser against dev: a new upload and its steps update both pages with no fixed-interval `GET /jobs` requests in the network log; stopping the API makes the pages poll again, and restarting it reconnects.

## 4. End-to-end tests

- [x] 4.1 Add `apps/e2e/tests/live-updates.spec.ts`:
  - API: `GET /job-events` without a token gets 401; with a token, an upload produces a `job-changed` event naming its job.
  - Page: a job page follows a job to `awaiting_review` while making no fixed-interval requests for the job (counted with `page.on('request')`).
  - Page: with `**/job-events` aborted via `page.route`, the job page still reaches `awaiting_review` by polling.

  Run `pnpm test:e2e` and verify it passes.

- [x] 4.2 Update `docs/testing.md` with what the live-update tests cover and how the fallback test blocks the stream.

## 5. Verification

- [x] 5.1 Run `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`; verify all pass.
- [x] 5.2 With `docker compose up -d --wait` and the `e2e` stage deployed, run `pnpm test:e2e`; verify it passes. Run `openspec validate add-live-job-updates --strict`.

## Workflow follow-up

- Archive the change once verified, which syncs its deltas into `openspec/specs/`.
- Later: deploy to AWS (ECS, Aurora, ALB) and load-test with k6, keeping the D3 and D6 notes in mind.
