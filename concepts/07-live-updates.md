# 7. Live updates

The jobs list and the job page update within about half a second of any change, without polling while connected. This doc walks through the evolution from polling to push, the choice of transport, how every write is caught, fan-out across API instances, batching, and how the design degrades when pieces fail.

## The evolution

| Version                                                | How pages learn about changes                                                        | Problem it left                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 1. Polling (_walking-skeleton D11_)                    | `GET /jobs` every 2 s, `GET /jobs/:id` every 2 s until final.                        | Constant load while idle, and up to 2 s of delay.                            |
| 2. SSE + NOTIFY (_add-live-job-updates_)               | Triggers announce each write, the API pushes "job X changed", and pages refetch.     | Progress writes (every 2 s × 4 transcodes) caused a flood of list refetches. |
| 3. Batched, by part (_improve-live-update-efficiency_) | Events say _what_ changed (`job` or `steps`), and the API batches per 250 ms window. | Current design.                                                              |

Starting with polling was deliberate. It is the simplest thing that works, and the transport could change later without touching the spec. Iterating from a working baseline, and measuring what hurts, is usually better than designing the final system up front.

## The design

```text
 any write path             Postgres                       each API instance                 browser tab
 (worker activity,   ---->  AFTER INSERT/UPDATE trigger    PostgresJobChangeFeed              useJobEventStream()
  API ingestion,            pg_notify('job_changed',       (one LISTEN connection)            (one shared stream)
  reconciler)                 'job:<id>' | 'steps:<id>')         |                                 |
                            delivered on COMMIT                  v                                 v
                                                           JobEventStreams                   createJobInvalidator
                                                           batch 250 ms, merge per job       batch 250 ms
                                                           one write per open stream  --SSE-->  refetch by part:
                                                                                              job  -> list + detail
                                                                                              steps -> detail only
```

## Choosing the transport: SSE

| Option                   | Fit                                                                                                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server-sent events**   | One-way, server to browser, which is exactly the need. Plain HTTP: the same auth guard, CORS, helmet and load balancer, with no upgrade handling. Picked. |
| WebSockets               | Two-way, which is not needed. Adds an upgrade path, a separate auth handshake and a Nest gateway.                                                         |
| Long polling             | Still one request per change per client, with more edge cases around timeouts and ordering.                                                               |
| Shorter polling interval | More load, still not live.                                                                                                                                |

One wrinkle: the browser's built-in `EventSource` cannot send an `Authorization` header, and this app keeps its access token in memory rather than in a cookie. So the web client opens the stream with `fetch` through the shared API client, which also gets refresh-on-401 for free, and parses the SSE text itself with a small, unit-tested parser (_live-updates D9_). A library would be a dependency for about 40 lines of parsing.

## Catching every write: database triggers

Who writes jobs and steps? The API (job creation), the worker's activities (status, progress, metadata, reviews) and the reconciler. That is many write sites in two apps. Publishing an event from each one would be easy to forget at one of them. So the database announces changes itself: a trigger on `jobs` and one on `job_steps` run after every insert and update, and send `job:<id>` or `steps:<job id>` on the `job_changed` channel ([`packages/db`](../packages/db/README.md)).

One exception: an update of `jobs` that changes only `reconciled_at` (the reconciler's check time) sends nothing, because no page shows it (_harden-for-growth D1_).

Properties of `NOTIFY` that make this fit well:

- **Delivered only on commit.** Listeners never hear about a change that rolled back.
- **Duplicates within one transaction are dropped.** Identical payloads are merged.
- **Guarded writes that match no row fire nothing.** A no-op retry is silent.
- **No new infrastructure.** It is the database already in use.

And its limits, which the rest of the design has to handle:

- **Not durable.** A listener that is disconnected misses notifications. That is covered by `resync`, below.
- **Payloads up to 8000 bytes.** The payload is a prefix and an ID, far below that.
- **A trigger is in the write path.** A broken trigger would fail writes. The function is tiny and tested against PGlite.
- **Hidden behavior.** Triggers are easy to overlook, so they are documented in the migration, in the `packages/db` README and here.

Rejected alternatives (_live-updates D2_): explicit `NOTIFY` calls after each write (forgettable); the worker publishing to Redis, SNS or EventBridge (new infrastructure for a single-database system, and the API's own writes would need it too); the API polling `updated_at` (that moves the polling, it does not remove it).

## Events are invalidations, not data

An event carries only `{ jobId, parts }`. The page then refetches through the normal endpoints. Why not push the job itself?

- **One read path.** Signed media links are generated per request, and access rules live in one place. An event stream with data would need a second serializer and its own access checks.
- **Nothing stale.** A refetch always returns the current state. A pushed payload could be older than one already shown if events arrive out of order.
- **Simple contracts.** `JobChangedEventSchema` in `@repo/contracts/job-events` is two fields.

The cost is an extra GET per change per open page. Batching keeps that small, and if load tests show it matters, pushing payloads is an optimization for later (_live-updates D8_).

`parts` lets each page decide what it needs. The jobs list shows no step fields, so it ignores `steps`-only changes. A job page refetches its job for either part.

TanStack Query refetches only _mounted_ queries, so a job page automatically ignores other jobs' events.

## Fan-out across instances

Each API instance opens **one** dedicated `LISTEN` connection, whatever the number of browser streams it serves. Every instance hears every notification. So:

- A browser can connect to **any** instance. No sticky sessions, no shared state and no pub/sub broker are needed between instances.
- Database connections grow with the number of API instances, not the number of users.

This works because the fan-out is cheap: one small notification reaches N instances, and each writes to its own streams. At very large scale (thousands of instances, or a database that cannot afford one listener per instance), the next step would be a broker such as Redis pub/sub, SNS or a managed WebSocket service.

## Batching: once per instance, before fan-out

During transcoding, four steps each record progress every 2 seconds, so notifications arrive in bursts. Version 2 wrote every notification to every stream. Version 3 batches once per instance ([`job-events/`](../apps/api/src/job-events/README.md)): the first change opens a 250 ms window, changes to the same job are merged, and when the window closes the result is written once to every open stream. A `resync` skips the window, because it makes clients refetch everything anyway.

Design points (_efficiency D2_):

- **A fixed window, not a sliding one.** A debounce that restarts on every event would never flush while progress writes keep coming, so pages would freeze exactly while work is running. A fixed window flushes every 250 ms however busy it is.
- **Batch before fan-out.** Merging and formatting once, then writing the same string to every stream, is O(events + streams) instead of O(events × streams).
- **The browser keeps its own 250 ms batch.** It merges events that arrive while a previous refetch is still running, and it keeps the client independent of the server's batching, which the polling fallback never sees.
- The worst-case added latency is 250 + 250 ms, well within the 2-second requirement.

## Missed events: resync and refetch on open

Notifications are not stored, so two kinds of gap have to be covered (_live-updates D5_):

1. **The API's listener reconnects.** postgres.js re-listens automatically and calls `onlisten` again. From the second call on, the feed emits `resync`, every stream sends `event: resync`, and clients refetch every job query they show.
2. **The browser's stream opens or reconnects.** The client refetches everything it shows once the stream is open. This includes the **first** open: the page's first fetch runs in parallel with opening the stream, so a change committed between the two would otherwise never be sent.

There is one more ordering subtlety in the browser. A refetch must start **after** the change it follows, or it can return the old state with nothing left to correct it. So the invalidator cancels any fetch already running (it may have read before the change), and a new batch waits for the previous batch's refetches instead of cancelling them, so a steady stream of events cannot starve them.

The alternative was event IDs with a replay buffer and `Last-Event-ID`. That needs a store of recent events, per instance or shared, for little gain, because a refetch already gives the current state. **When events are invalidations, recovery is just "refetch".**

## Stream lifecycle and limits

`GET /job-events` is written by hand on the raw response rather than with Nest's `@Sse()` decorator, because it needs three things `@Sse()` cannot do (_live-updates D4_):

- **Answer 503 before any stream headers** when the per-instance limit (`JOB_EVENTS_MAX_STREAMS`, default 100) is reached. Each stream holds a socket and timers, and a misbehaving load test should hit a clear limit rather than exhaust the process.
- **Send a heartbeat comment** (`: heartbeat`, every 15 s). It keeps idle proxies and load balancers (an ALB's default idle timeout is 60 s) from closing the connection.
- **End at a computed time:** when the access token the stream was opened with expires. Otherwise a stream would outlive its credential, and a signed-out session would keep receiving events. The client then refreshes and reconnects.

Response headers include `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, so proxies pass events through instead of buffering them. If response compression is ever added, it must skip `text/event-stream`.

## Degrading gracefully

The web client shares one stream across pages (reference-counted, and kept for 1 s after the last page unmounts so navigating between pages keeps the connection). Its state drives the polling fallback: pages poll every 2 s only while the stream is not open ([the jobs page](../apps/web/src/pages/_signed-in/jobs/README.md)).

| What fails                                   | What happens                                                                              | What the user sees               |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------- |
| The listener connection drops                | postgres.js reconnects; `resync`; clients refetch                                         | A short delay, then current data |
| The browser's stream drops (network, deploy) | Polling every 2 s; reconnect after 1, 2, 4, 8, 16, then 30 s with jitter; refetch on open | Slightly slower updates          |
| No bytes for 45 s (not even a heartbeat)     | The client aborts and reconnects (a watchdog for proxies that buffer)                     | Same                             |
| 503 (stream limit)                           | Treated as a drop                                                                         | Updates by polling               |
| The access token expires                     | The API ends the stream; the client refreshes and reconnects                              | Nothing                          |
| The refresh fails                            | The signed-out handler runs                                                               | The sign-in page                 |

The principle: **live updates are an optimization, never a dependency.** If any part of the push path fails, the page falls back to the previous design (polling) instead of going stale. Nothing in this feature can fail a job either: triggers only announce, and streams only read.

## Deployment notes

- **RDS Proxy pins sessions that use `LISTEN`**, which defeats pooling. The listener connection should go directly to the database.
- **Keep the heartbeat well under the load balancer's idle timeout** (15 s against 60 s).
- **Rolling deploys:** a new payload format and an old API instance can overlap. The old instance logs and ignores payloads it cannot parse, and its clients fall back to polling only if their stream drops. That was acceptable for a single-user app. A stricter approach is to accept both formats for one release.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>SSE, WebSockets or polling?</strong></summary>

The flow is one-way, server to browser, so SSE is enough. It is plain HTTP: the same auth, CORS and load balancer, with no upgrade path. WebSockets add two-way complexity that is not needed. Polling was the starting point and remains the fallback when the stream is down.

</details>

<details>
<summary><strong>How do you make sure every write produces an event, even from code you forget about?</strong></summary>

Put it in the database. `AFTER INSERT OR UPDATE` triggers on `jobs` and `job_steps` call `pg_notify`. Notifications are sent only on commit, identical payloads are merged within a transaction, and no-op guarded updates fire nothing. No application code can forget.

</details>

<details>
<summary><strong>Why send "job X changed" instead of the job's data?</strong></summary>

One read path (signed links and access rules stay in the GET endpoints), no stale payloads when events reorder, a tiny contract, and trivial recovery: a missed event is fixed by refetching. The cost is an extra GET per change, kept small by batching.

</details>

<details>
<summary><strong>NOTIFY is not durable. How do you avoid missing updates?</strong></summary>

When the listener reconnects, the API sends `resync` and clients refetch everything they show. When the browser's stream opens or reconnects, including the first time, it refetches everything it shows. Refetches cancel fetches that started before the change. Event IDs with replay were rejected: a refetch already gives the current state.

</details>

<details>
<summary><strong>Progress writes flood the stream. What did you change?</strong></summary>

Two things. The payload says which table changed (`job:` or `steps:`), so the jobs list ignores step-only changes. The API batches once per instance in a **fixed** 250 ms window, merging per job, and writes one string to every stream. A sliding (debounce) window would never flush during steady progress.

</details>

<details>
<summary><strong>How does this work with ten API instances?</strong></summary>

Each instance has one `LISTEN` connection and receives every notification, so any browser can connect to any instance. No sticky sessions, no broker. It stops scaling when the notification rate or the instance count gets large; then you move to Redis, SNS or Kafka with per-subscriber filtering.

</details>
