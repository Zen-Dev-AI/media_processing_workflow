# `jobs/`

The jobs page: upload a file, and watch the list change without reloading. The live updates here also serve the [job page](./$jobId/README.md).

## Files

| File                            | What it does                                     |
| ------------------------------- | ------------------------------------------------ |
| `index.tsx`                     | The page: form, table, "Load more"               |
| `components/upload-form.tsx`    | Checks the file, asks for a signed form, uploads |
| `components/job-table.tsx`      | The list                                         |
| `hooks/use-job-event-stream.ts` | Connects a page to the shared event stream       |
| `lib/job-invalidator.ts`        | Turns events into refetches                      |
| `lib/format.ts`                 | Sizes, dates and durations for display           |
| `../../../api/uploads.ts`       | `POST /uploads`, then the post to S3             |
| `../../../api/jobs.ts`          | Job requests, query keys and polling rules       |
| `../../../api/job-events.ts`    | One event stream per tab, with reconnects        |

## Data flow

```text
file --> POST /uploads --> signed form --> POST to S3 --> "processing will start"
                                                              (no job yet)

GET /job-events --> job-changed {jobId, parts} --> invalidate queries --> refetch
stream down     --> poll every 2 s until it's back
```

## Key code

### Refetching only what changed

From `lib/job-invalidator.ts`:

```ts
onEvent: (event: JobStreamEvent) => {
  if (event.type === 'resync') {
    resync = true;
  } else {
    changed.add(event.jobId);
    if (event.parts.includes('job')) listChanged = true;
  }
  timer ??= setTimeout(flush, INVALIDATE_BATCH_MS);
},
```

Transcodes report progress every 2 seconds. The list shows no step details, so a change to `steps` alone leaves it alone. Events are also collected for 250 ms, and a new round waits until the last refetch has finished.

### Opening counts as missing something

From `../../../api/job-events.ts`:

```ts
await this.connect(signal, () => {
  attempt = 0;
  // Changes before this point were not sent to us: while disconnected,
  // and on the first open, after the page's first fetch began (D5).
  this.emit({ type: RESYNC_EVENT });
});
if (signal.aborted) return;
this.setState('closed');
await pause(
  backoffDelay(attempt++, this.deps.random ?? Math.random),
  signal,
);
```

Anything may have changed while the stream was down, so every open starts with a full refetch. Failed attempts wait longer each time, with some randomness so that all browsers don't return at once.

## Not obvious from the code

- **`fetch`, not `EventSource`.** `EventSource` can't send an `Authorization` header.
- **45 seconds of silence means the stream is dead.** The server sends a heartbeat every 15.
- **The stream closes 1 second after the last page leaves it**, so moving between pages reuses it.
- **The upload uses plain `fetch`, with no bearer token.** S3 rejects a form post that has one. The file must also be the form's last field.
- **`components/`, `hooks/`, `lib/` and this README aren't routes.** The route generator skips them.

## Try it

In `lib/job-invalidator.ts`, make `listChanged = true` unconditional. How many list requests does one long transcode cause? Then run:

```bash
pnpm --filter @repo/web exec vitest run job-invalidator
```

<details><summary>What happens</summary>

One test fails, "refetches only the job's page for a steps-only change". In the app, the list would refetch about every 2 seconds during a transcode.

</details>

## Related

- The idea: [Live updates](../../../../../../concepts/07-live-updates.md)
- The server's half: [`job-events/`](../../../../../api/src/job-events/README.md)
