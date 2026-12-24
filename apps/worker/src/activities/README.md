# `activities/`

Everything a workflow can't do itself: database writes, S3, FFmpeg. These are Nest providers, so they get their dependencies injected, and `TemporalWorkerService` hands their methods to Temporal.

## Files

| File                       | What it does                                                                     |
| -------------------------- | -------------------------------------------------------------------------------- |
| `activities.ts`            | The interfaces workflows are typed against. Types only                           |
| `job-status.activities.ts` | Job and step status writes                                                       |
| `media.activities.ts`      | `promoteSource`, `probeMedia`                                                    |
| `output.activities.ts`     | Thumbnail, preview, HLS renditions, master playlist                              |
| `captions.activities.ts`   | Starts, checks and stores captions: see [`transcribe/`](../transcribe/README.md) |
| `heartbeat.ts`             | Heartbeats at most once a second                                                 |
| `work-dir.ts`              | A temp folder per attempt, removed afterwards                                    |
| `error-message.ts`         | Cuts an error down to one safe line for the user                                 |

## Data flow

```text
createPreview (one attempt)
  StepRecorder: step -> running, attempt n
    work dir --> download source --> ffmpeg --> upload output --> remove the dir
                 heartbeat while bytes or frames move
  returns {attempt, startedAt} --> the workflow records the success
```

## Key code

### Moving a job forward

From `job-status.activities.ts`:

```ts
const { rows, status } = await this.db.transaction(async (tx) => {
  const updated = await tx
    .update(jobs)
    .set({
      status: 'running',
      startedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(jobs.id, jobId), eq(jobs.status, 'queued')))
    .returning({ id: jobs.id });
  // Also on a repeat (the job is running already), so a retry after a
  // lost response still creates the rows; existing rows are kept.
  const [job] = await tx
    .select({ status: jobs.status })
    .from(jobs)
    .where(eq(jobs.id, jobId));
  if (job?.status === 'running') {
    await tx
      .insert(jobSteps)
      .values(STEP_NAMES.map((name) => ({ jobId, name })))
      .onConflictDoNothing();
  }
  return { rows: updated.length, status: job?.status ?? null };
});
```

The `WHERE` clause names the only status this write may leave. A repeated or late call matches no row. The step rows are inserted with `onConflictDoNothing` for the same reason, and only while the job is running.

### Errors that retrying can't fix

From `media.activities.ts`:

```ts
function toActivityError(err: unknown): unknown {
  if (
    err instanceof SourceMissingError ||
    err instanceof UnsupportedMediaError
  ) {
    return ApplicationFailure.create({
      message: err.message,
      type: err.name,
      nonRetryable: true,
    });
  }
  return err;
}
```

Temporal retries whatever isn't marked non-retryable. A file that isn't media will never become media, so it fails on the first attempt.

### A clean folder for every attempt

From `work-dir.ts`:

```ts
for (let earlier = 1; earlier < attempt; earlier++) {
  await removeQuietly(join(jobDir, `${step}-${earlier}`));
}
const dir = join(jobDir, `${step}-${attempt}`);
await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });
try {
  await work(dir);
} finally {
  await rm(dir, { recursive: true, force: true });
  // Only removes an empty folder, so it fails while other steps run.
  await rmdir(jobDir).catch(() => {});
}
```

The attempt number is in the folder name, because an attempt that Temporal gave up on may still be writing when the next one starts.

## Not obvious from the code

- **A heartbeat means progress, not just life.** Transcodes heartbeat when bytes or frames move, so a hung FFmpeg is noticed too. The thumbnail uses a timer: it's one quick frame.
- **`error.name` isn't enough for Temporal.** The SDK uses the class name as the type, so listing `UnsupportedMedia` in the retry policy silently matches nothing. Hence the explicit `ApplicationFailure`.
- **Transcodes download the source first.** A signed link could expire during an hour-long transcode.
- **Final statuses never change.** No `WHERE` clause here matches a finished job.
- **`options` is missing for runs started before `step-success-writes`.** Those activities still write their own success.

## Try it

In `job-status.activities.ts`, remove `eq(jobs.status, 'queued')` from the guard in `markRunning`. Which jobs could come back to life? Then run:

```bash
pnpm --filter @repo/worker exec vitest run job-status
```

<details><summary>What happens</summary>

Five tests fail: failed and succeeded jobs go back to `running`, finished jobs get new step rows, and a repeat is no longer a no-op.

</details>

## Related

- The idea: [Consistency and idempotency](../../../../concepts/06-consistency-and-idempotency.md)
- Step records: [`steps/`](../steps/README.md). FFmpeg: [`transcode/`](../transcode/README.md)
