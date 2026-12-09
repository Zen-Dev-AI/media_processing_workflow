# Design: add-live-job-updates

## Context

- **Polling today:** the jobs page refetches `GET /jobs` every 2 s for as long as it is open. The job page refetches `GET /jobs/:id` every 2 s until the job is final (`apps/web/src/api/jobs.ts`).
- **Who writes jobs and steps:**
  - The API creates jobs when it handles an upload event.
  - The worker's activities write job and step status, step progress (every few seconds while transcoding), metadata and review results.
  - The reconcile activity fixes stuck jobs.
  - So there are many write sites, in two apps.
- **Auth:**
  - The web app keeps the access token in memory and sends it as `Authorization: Bearer`. Access tokens live 15 minutes.
  - Only the refresh endpoints use a cookie.
  - The browser's `EventSource` cannot send headers.
- **Database client:** both apps use postgres.js through Drizzle; postgres.js supports `LISTEN` on its own connection and re-listens after reconnecting. Unit tests use PGlite, which also supports `LISTEN`/`NOTIFY`.
- **Later deployment:** the API will run as several ECS tasks behind an ALB (60 s idle timeout by default), on Aurora PostgreSQL. k6 will load-test it.

## Goals / Non-Goals

**Goals**

- Pages update within about a second of a change, with no fixed-interval requests while connected.
- One mechanism that catches every write, whichever app or code path made it.
- Works unchanged with several API instances.
- Degrades to today's polling, never to a page that stops updating.

**Non-Goals**

- Full job data in events, event replay or ordering guarantees.
- Live updates for anything but jobs and steps.
- Per-user filtering (single user), deployment and load tests.

## Decisions

### D1. Server-sent events, not WebSockets or long polling

Updates flow one way, server to browser. SSE is plain HTTP: it passes through the existing auth guard, CORS, helmet and the ALB with no upgrade handling, and the browser format is simple text.

- **Alternatives:**
  - **WebSockets:** two-way, which this does not need; they add an upgrade path, a separate auth handshake and a gateway in Nest.
  - **Long polling:** still one request per change per client, with more edge cases.
  - **Shorter polling interval:** more load, still not live.

### D2. Postgres triggers announce changes with `NOTIFY`

A migration adds one trigger function, `notify_job_changed()`, and `AFTER INSERT OR UPDATE ... FOR EACH ROW` triggers on `jobs` and `job_steps`. Each trigger calls `pg_notify('job_changed', <job id>)` (`NEW.id` for jobs, `NEW.job_id` for steps).

- **Why it fits:**
  - Postgres delivers notifications only when the transaction commits, so listeners never see a change that rolled back.
  - It drops identical payloads within one transaction, so a transaction touching a job and its nine steps sends one notification.
  - The guarded updates that match no row (repeated activities) fire nothing.
- **Migration:** written as a Drizzle custom migration (`drizzle-kit generate --custom`), since Drizzle's schema does not model triggers.
- **Alternatives:**
  - **Explicit `NOTIFY` after each write in the code:** easy to forget at one of many write sites in two apps; the trigger cannot be skipped.
  - **The worker publishing to Redis, SNS or EventBridge:** new infrastructure for a single-database system, and the API's own writes would need the same treatment.
  - **The API polling the database for `updated_at` changes:** moves the polling, not removes it.
- **Limits:**
  - `NOTIFY` is not durable: a listener that is disconnected misses notifications. That is handled by D5's `resync`.
  - The payload is the job id only, far below the 8000-byte limit.

### D3. A `JobChangeFeed` interface in the API

- **The interface:** `JobChangeFeed` (DI token `JOB_CHANGE_FEED`) exposes an RxJS `Observable` of feed events, `{ type: 'job-changed', jobId }` or `{ type: 'resync' }`.
- **The Postgres implementation:** `PostgresJobChangeFeed` opens a dedicated postgres.js client (`max: 1`) on module init and calls `sql.listen('job_changed', ...)`. postgres.js calls the `onlisten` callback on the first listen and after every reconnect; from the second call on, the feed emits `resync` (D5). It closes the client on shutdown.
- **Unit tests:** use `FakeJobChangeFeed`, whose `emit()` pushes events. The trigger itself is tested against PGlite with `client.listen`: an insert or update of a job or step notifies with the job id, and a guarded update that matches no row does not.
- **Database connections:** one extra connection per API instance, whatever the number of open streams.
- **IAM:** none; this is the database, not an AWS service.
- **Several instances:** every API instance listens and gets every notification, so a client can be connected to any instance; no sticky sessions or shared state needed.
- **Later deployment note:** the listener needs a direct connection to Aurora. RDS Proxy pins sessions that use `LISTEN`, so the listener should bypass a proxy if one is added.

### D4. `GET /job-events`: a hand-written stream in the controller

The controller takes the raw response (`@Res()`) and writes the stream itself, rather than using Nest's `@Sse()` decorator.

- **Why not `@Sse()`:**
  - The handler must answer 503 when the stream limit is reached (D6) before any stream headers are sent.
  - The heartbeat is an SSE comment line (`: heartbeat`), which `@Sse()` cannot send.
  - The stream must end at a computed time (D7).
- **What it writes:**
  - Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, and `X-Accel-Buffering: no` so proxies do not buffer.
  - A `retry: 1000` line first, then one SSE event per feed event: `event: job-changed` with data `{"jobId":"..."}`, or `event: resync` with data `{}`.
  - A heartbeat comment every `JOB_EVENTS_HEARTBEAT_MS` (default 15 000, well under the ALB's 60 s idle timeout and the spec's 30 s).
- **Closing:** on the request's `close` event it unsubscribes and clears its timers.
- **Contracts:** event names and the `JobChangedEvent` schema live in `@repo/contracts/job-events` and are used by both sides.
- **Auth:** the route uses the global auth guard like every other signed-in route.
- **Alternative:** a separate `JobEventsService` holding the stream logic with a thin controller. Chosen: a small `JobEventStreams` service owns the open-stream count and the formatting, so it can be unit-tested without HTTP. The controller only wires it to the response.

### D5. Missed events: `resync` and refetch on reconnect

Notifications are not stored, so two kinds of gap are covered:

- **The API's listener reconnects:** the feed emits `resync`, and every open stream sends `event: resync`. Clients then refetch every job query they show.
- **The browser's stream opens or reconnects:** the client refetches every job query it shows once the stream opens. This includes the first open: the page's first fetch runs in parallel with opening the stream, so a change committed between the two would otherwise never be sent.
- **Alternative:** event ids with a replay buffer and `Last-Event-ID`. It needs a store of recent events (per instance, or shared across instances) for little gain, since a refetch already gives the current state.

### D6. A per-instance stream limit

- **The limit:** `JOB_EVENTS_MAX_STREAMS` (default 100) caps open streams per instance; one more gets 503 in the API's error format.
- **Why:** each stream holds a socket and timers. Under k6 a misbehaving test should hit a clear limit, not exhaust the process.
- **Rate limiting:** opening a stream counts as one request against the existing rate limit. The client's backoff (D9) keeps reconnects well under it.

### D7. Streams end when their token expires

- **How:** the global auth guard verifies the token. `JwtBearerProvider` returns the verified claims as the session, so the handler reads `exp` with `@CurrentSession()` and ends the stream at that time. No guard change is needed.
- **The client's side:** it reconnects, refreshing the token first if needed (D9).
- **Why:** without this, a stream opened with a token outlives the token, and a session ended by sign-out or expiry would keep receiving events.
- **Alternative:** checking the token on every event. It does not catch a quiet stream, and the expiry time is already known.

### D8. Events are invalidations; the pages refetch through existing endpoints

- **What an event triggers:**
  - The jobs page refetches the list on every `job-changed`.
  - The job page refetches its job only when the event names it.
- **Why not send the data:** events carry no job data, so the stream needs no serializer and leaks nothing the GET endpoints would not return. The signed media links stay generated per request.
- **Implementation:** TanStack Query's `invalidateQueries` refetches only queries that are mounted, which gives "only what the event concerns" for free.
- **Bursts:** progress writes can produce several events a second during transcoding. The client batches invalidations for 250 ms. A batch waits for the previous batch's refetches to finish rather than restarting them, so steady events cannot starve them; it then cancels any other fetch still running (for example the page's first fetch), because that fetch may have read the data before the change.
- **Alternative:** full job payloads in events (no extra GET). It needs a second serialization path, and events for list and detail would differ. Rejected for now; it could come later if the extra GETs show up in load tests.

### D9. The web client: one shared, fetch-based stream

- **The stream:** `apps/web/src/api/job-events.ts` opens the stream with `fetch` and the bearer token from the session, and parses the SSE text itself.
  - The parser is a small, pure function with unit tests.
  - Rejected: `EventSource`, which cannot send the header, and a library, a dependency for about 40 lines of parsing.
- **Sharing:** the stream is shared and reference-counted. Both pages call `useJobEventStream()`; the first caller opens it and the last unmount closes it, so moving between the jobs page and a job page keeps one connection. Its state (`connecting`, `open`, `closed`) is exposed through `useSyncExternalStore`.
- **Reconnects:**
  - **401:** call `session.refresh()` and reconnect. A failed refresh runs the signed-out handler.
  - **Any other failure, or the stream ending:** reconnect after 1, 2, 4, 8, 16, then 30 s (with jitter), resetting after a successful open.
  - **Silence:** if nothing, not even a heartbeat, arrives for 45 s, abort and reconnect.
- **Polling while down:** the query options take the stream state. `refetchInterval` is `false` while the stream is open and today's 2 s interval otherwise, so a dropped stream degrades to the current behavior.
- **Alternative:** opening the stream in the `_signed-in` layout for every page. It would hold a connection on pages that do not need it.

## Failure modes

| What fails                                                | What happens                                                                                    | What the user sees                                                               |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| The API's listener connection drops                       | postgres.js reconnects and re-listens; the feed emits `resync`; streams tell clients to refetch | Possibly a short delay, then current data                                        |
| The browser's stream drops (network, API restart, deploy) | Client polls every 2 s and reconnects with backoff, then refetches once                         | No change except slightly slower updates while polling                           |
| `GET /job-events` refused with 503 (limit) or blocked     | Same as a drop: polling continues, reconnect with backoff                                       | Pages update by polling                                                          |
| Access token expires                                      | API ends the stream; client refreshes the token and reconnects                                  | Nothing                                                                          |
| Refresh fails (session ended)                             | Signed-out handler sends the user to sign in                                                    | The sign-in page, as for any signed-in request                                   |
| A trigger fails                                           | The write's transaction fails, and the activity or request is retried as today                  | A job may take longer; this would be a bug in the trigger, covered by unit tests |

Nothing in this change fails a job: the triggers only announce changes, and the streams only read.

## Risks / Trade-offs

- **Extra GETs per change:** each event costs one list or job request per open page. That is far fewer than polling while idle, but could be more during a burst; mitigated by the 250 ms batching.
- **Trigger in the write path:** `pg_notify` adds a little work to every job and step write, and a broken trigger would fail writes. The function is tiny and unit-tested against PGlite.
- **Hidden behavior in the database:** triggers are easy to overlook. `docs/architecture.md` and a comment in the migration explain them.
- **Proxies and buffering:** a proxy that buffers responses would hold events back. The headers ask it not to, and the heartbeat watchdog falls back to polling if events never arrive.
- **Compression:** if response compression is ever added, it must skip `text/event-stream`.

## Migration Plan

1. Apply the trigger migration (`pnpm db:migrate`). It changes no data and can be applied while apps run.
2. Deploy the API with the stream; old web clients keep polling.
3. Ship the web client. Rollback is removing the client hook (pages poll again); the triggers are harmless without listeners.
