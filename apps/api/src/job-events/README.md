# `job-events/`

`GET /job-events` is a server-sent event stream that tells browsers which jobs changed. It carries no job data: pages refetch through the normal routes.

## Files

| File                          | What it does                                               |
| ----------------------------- | ---------------------------------------------------------- |
| `job-events.controller.ts`    | Opens the stream, or answers 503 when the instance is full |
| `job-event-streams.ts`        | Batches changes and writes them to every open stream       |
| `job-change-feed.ts`          | The `JobChangeFeed` interface                              |
| `postgres-job-change-feed.ts` | The Postgres version: one `LISTEN` connection per instance |

## Data flow

```text
any write to jobs or job_steps
  --> trigger: pg_notify('job_changed', 'job:<id>' or 'steps:<id>')
  --> PostgresJobChangeFeed (one LISTEN connection)
  --> batchJobEvents (250 ms windows)
  --> every open stream --> browser refetches
```

| On the stream                                                    | Meaning                                              |
| ---------------------------------------------------------------- | ---------------------------------------------------- |
| `event: job-changed`, `{"jobId": ..., "parts": ["job","steps"]}` | The job row changed, its steps changed, or both      |
| `event: resync`                                                  | Changes may have been missed: refetch everything     |
| `: heartbeat`                                                    | Every 15 s, so idle proxies keep the connection open |

## Key code

### A fixed window

From `job-event-streams.ts`:

```ts
const subscription = source.subscribe({
  next: (event) => {
    if (event.type === RESYNC_EVENT) {
      drop();
      subscriber.next(RESYNC_CHUNK);
      return;
    }
    const parts = pending.get(event.jobId) ?? new Set<JobChangePart>();
    for (const part of event.parts) parts.add(part);
    pending.set(event.jobId, parts);
    timer ??= setTimeout(flush, windowMs);
  },
```

`??=` starts the timer on the first change and leaves it alone after that. Restarting it on each change (a debounce) would never flush while a transcode keeps writing progress. The batch is built once per instance, not once per browser.

### Reconnecting

From `postgres-job-change-feed.ts`:

```ts
private onListen(): void {
  if (!this.listening) {
    this.listening = true;
    this.logger.log(`Listening for job changes on ${JOB_CHANGED_CHANNEL}`);
    if (this.missedChanges) this.events.next({ type: 'resync' });
    return;
  }
  this.logger.warn(
    'Job change listener reconnected; asking clients to resync',
  );
  this.events.next({ type: 'resync' });
}
```

Postgres doesn't keep notifications for a listener that's away. After a reconnect, `resync` asks every client to refetch, which repairs whatever was missed.

## Not obvious from the code

- **The events come from database triggers**, in [`packages/db`](../../../../packages/db/README.md), so no write can forget to announce itself.
- **A stream ends when its access token expires.** The browser refreshes and reconnects, so no stream outlives the token it was opened with.
- **Any instance can serve any browser**, because each one hears every change.
- **`LISTEN` needs a direct connection.** A pooler such as RDS Proxy would pin it.
- **An unreachable database doesn't stop the API from starting.** The feed keeps retrying and sends `resync` once connected.

## Try it

In `job-event-streams.ts`, replace `timer ??= setTimeout(flush, windowMs);` with `clearTimeout(timer); timer = setTimeout(flush, windowMs);`. When would a browser hear about a job that changes every 100 ms? Then run:

```bash
pnpm --filter @repo/api exec vitest run job-event-streams
```

<details><summary>What happens</summary>

The test "keeps writing every window while changes keep coming" fails: nothing is sent until the changes stop.

</details>

## Related

- The idea: [Live updates](../../../../concepts/07-live-updates.md)
- The browser's half: [`pages/_signed-in/jobs`](../../../web/src/pages/_signed-in/jobs/README.md)
