# Design

## Context

Today (see `openspec/specs/job-updates/spec.md` and the archived `add-live-job-updates` design):

- Triggers on `jobs` and `job_steps` call `pg_notify('job_changed', <job id>)` after every insert or update. Postgres drops identical payloads within one transaction and delivers on commit.
- `PostgresJobChangeFeed` (one LISTEN connection per API instance) turns each notification into `{ type: 'job-changed', jobId }`.
- `JobEventStreams` formats each feed event once (`map` + `share`) and every open stream writes it straight away, so one notification is one write per stream.
- In the browser, `createJobInvalidator` batches events for 250 ms, then refetches the jobs list and each named job's detail. A batch waits for the previous batch's refetches before starting.
- `StepRecorder.recordProgress` updates `job_steps.progress` every 2 s for each running transcode step. The jobs list (`JobSchema`) has no step or progress fields.

See proposal.md (Why) for the cost this causes.

## Goals / Non-Goals

**Goals:**

- At most one write per stream per 250 ms window, whatever the number of notifications.
- No jobs-list refetch caused by a change that only touched steps.
- Job pages keep showing step progress live.

**Non-Goals:**

- Changing how often the worker writes progress.
- Cross-instance fan-out, event replay, or sending job data in events.
- Removing the browser's own batching (see D4).

## Decisions

### D1. The notification payload names the table: `job:<id>` or `steps:<id>`

A new migration replaces `notify_job_changed()` (`CREATE OR REPLACE FUNCTION`; the triggers stay as they are). The function sends `job:` plus `NEW.id` for `jobs`, and `steps:` plus `NEW.job_id` for `job_steps`. A transaction that writes a job and its steps now sends two notifications instead of one; batching (D2) merges them again.

The feed parses the prefix and emits `{ type: 'job-changed', jobId, parts: ['job'] }` or `['steps']`. A payload it cannot parse is logged and ignored, as today.

Alternatives considered:

- **JSON payload** (`{"jobId":...,"table":...}`): self-describing, but longer, and parsing JSON for every notification on the listener buys nothing over a fixed prefix.
- **Two channels** (`job_changed`, `job_steps_changed`): two LISTENs and two code paths for one concern.
- **Skip progress-only writes in the trigger** (`WHEN (OLD.status IS DISTINCT FROM NEW.status)` on `job_steps`): the cheapest, but job pages would lose live progress, which they show today.

### D2. The API batches once per instance, before fan-out

`JobEventStreams` builds one shared pipeline from the feed. It replaces today's `map(formatEvent), share()`:

- The first `job-changed` event opens a 250 ms window. Events in the window are merged per job: one entry per job id, its `parts` the union of all parts seen.
- When the window closes, the merged events are formatted as one string (one `event: job-changed` block per job), and every open stream writes that string once.
- `resync` drops the pending window (a resync makes clients refetch everything, which covers those changes) and goes out at once.
- When the feed completes (shutdown), a pending window is dropped and streams end as today. Clients reconnect and refetch on open.

The window is a constant (`JOB_EVENTS_BATCH_MS = 250`), not configuration. Nothing needs to tune it yet; it can become an env setting like the heartbeat if k6 shows a reason.

Alternatives considered:

- **Batch per stream:** repeats the merging and formatting for every stream, which is the waste being removed.
- **Batch in the feed:** the feed would mix "what Postgres said" with "how streams want it". Keeping the feed a plain source keeps its tests (reconnect, resync, parsing) as they are.
- **A sliding window** (restart the timer on each event): under steady progress writes it would never flush, so pages would stop updating while work runs.
- **Leave batching to the browser only** (today): the browser already merges, but only after the server has written, and the browser parsed, every notification.

### D3. The event keeps its name and gains `parts`

`job-changed` data becomes `{"jobId":"<id>","parts":["job"|"steps", ...]}`, with `parts` non-empty and without duplicates, defined in `@repo/contracts/job-events` (`JobChangedEventSchema`, `JobEvent`). Each event still names one job, so the client's parser and stream logic do not change; only the handling of the data does.

Alternatives considered:

- **One `jobs-changed` event per window carrying a list of jobs:** fewer bytes for big bursts, but a new event name and a second shape for clients to handle. The per-window string from D2 already gives one write per window.
- **A boolean `listChanged`:** says what the jobs page needs, but couples the contract to one page. `parts` says what changed and lets each page decide.

### D4. The browser refetches by part, and keeps its own batching

`createJobInvalidator` notes, per batch, the jobs named and whether any event had the `"job"` part. On flush:

- It refetches the jobs list only if some job in the batch has `"job"` in its parts.
- It refetches each named job's detail whatever its parts.
- `resync` refetches everything, as today.

The 250 ms browser batch stays. With server batching it rarely merges anything, but it still merges events that arrive while a previous refetch runs, and it keeps the invalidator independent of how the server batches. The extra delay (at most 250 ms on top of the server's 250 ms) is well within the spec's "within 2 seconds".

Alternative considered: flush on the next tick instead of after 250 ms, removing the extra delay. Rejected for now: it relies on the server's batching to keep refetches rare, and the polling fallback path never sees server batching.

## Risks / Trade-offs

- **[Up to 250 ms more delay before a stream hears a change]** → Within the 2 s the spec allows. The window is one constant if it needs changing.
- **[A transaction touching a job and its steps now sends two notifications]** → D2 merges them into one event per window, so clients see no difference.
- **[Payload shape changes between API versions]** → The API and the migration ship together; the migration runs before the API starts (`runMigrations()`). During a rolling deploy on AWS later, an old API instance would log and ignore the new payloads until replaced; its clients fall back to polling only if the stream drops. Acceptable for a single-user app.
- **[Batching hides very short-lived states]** → Clients refetch the current state anyway; events never carried the intermediate states.

## Failure modes

Unchanged from `add-live-job-updates`, with one addition:

- **Listener disconnects:** postgres.js reconnects; the feed emits `resync`; D2 sends it at once and drops the pending window.
- **Malformed payload** (including an old bare-id payload): logged as a warning and ignored; no event is sent.
- **API shutdown with a pending window:** the window is dropped; streams end; clients reconnect to another instance or after restart, and refetch on open.
- Nothing here fails a job. If the stream stops, pages fall back to polling as before.

No external service, interface or IAM permission changes.

## Migration Plan

1. Add the migration (`pnpm db:generate` with a custom SQL file, as for `0005`); it replaces the function only.
2. Deploy as usual: migrations run on API start. Rollback is a new migration restoring the `0005` function body, together with the previous API and web build.
