# `workflows/`

The orchestration code: which step runs when, what a failure means, and waiting for a reviewer. Temporal replays this code from a run's history after every restart, so it must make the same decisions each time.

## Files

| File                         | What it does                                                              |
| ---------------------------- | ------------------------------------------------------------------------- |
| `index.ts`                   | What Temporal bundles: re-exports every workflow                          |
| `process-job.workflow.ts`    | One run per job: the step graph, failures and the review gate             |
| `plan.ts`                    | Which outputs a source needs. Pure function                               |
| `review-gate.ts`             | When to refuse a review. Pure function                                    |
| `analysis.ts`                | Waits for a managed service: see [`transcribe/`](../transcribe/README.md) |
| `reconcile-jobs.workflow.ts` | Repairs jobs: see [`reconcile/`](../reconcile/README.md)                  |
| `fixtures/`                  | Recorded histories of older runs, replayed by the tests                   |

## Data flow

```text
promote --> probe --+--> thumbnail ---------------------------+
                    +--> preview --+--------------------------+--> qc_review
                    |              +--> captions -------------+    (waits for
                    +--> hls_360p --+                         |     submitReview)
                    +--> hls_720p --+--> hls_playlist --------+
                    +--> hls_1080p -+
```

| Queue                        | Runs                                            | At once                             |
| ---------------------------- | ----------------------------------------------- | ----------------------------------- |
| `media-processing`           | Workflows, and every activity except transcodes | SDK default                         |
| `media-processing-transcode` | `createPreview`, `createHlsRendition`           | `TRANSCODE_CONCURRENCY` (default 2) |

## Key code

### One policy per kind of work

From `process-job.workflow.ts`:

```ts
function transcodeActivities() {
  return proxyActivities<
    Pick<OutputActivitiesApi, 'createPreview' | 'createHlsRendition'>
  >({
    taskQueue: transcodeTaskQueue(workflowInfo().taskQueue),
    startToCloseTimeout: '60 minutes',
    heartbeatTimeout: '60 seconds',
    retry: {
      maximumAttempts: 3,
      initialInterval: '5 seconds',
      backoffCoefficient: 2,
    },
  });
}
```

A transcode may take an hour, but a dead worker is noticed within a minute because the activity must heartbeat.

From `process-job.workflow.ts`:

```ts
} = proxyActivities<JobStatusActivitiesApi>({
  startToCloseTimeout: '10 seconds',
  retry: {
    initialInterval: '1 second',
    backoffCoefficient: 2,
    maximumInterval: '30 seconds',
  },
});
```

Status writes have no `maximumAttempts`, so they retry until Postgres is back. They're safe to repeat, and giving up would leave a job `running` forever.

### One failed output doesn't stop the rest

From `process-job.workflow.ts`:

```ts
async function run(step: StepName, work: () => Promise<StepAttempt>) {
  if (!plan.run.includes(step)) return false;
  try {
    const attempt = await work();
    if (recordSuccess) await recordSuccess(step, { ...attempt });
    return true;
  } catch (err) {
    const message = failureMessage(err);
    failures.set(step, message);
    await recordStepFailed(jobId, step, message);
    return false;
  }
}
```

`run` never throws. It records the failure and returns `false`, so a broken preview still leaves a playable stream. The job fails after every output has ended, with the first failure in step order.

### The review gate

From `process-job.workflow.ts`:

```ts
{
  validator: (review) => {
    const refusal = reviewRefusal(
      { awaitingReview, decided: decision !== undefined },
      review,
    );
    if (refusal) throw refusal;
  },
},
```

The validator runs before anything is written to the run's history, so a refused review leaves no trace. The handler sets `decision` before its first `await`, which is why a double click can't be accepted twice.

### Changing code while runs wait

From `process-job.workflow.ts`:

```ts
function successWrites(jobId: string): RecordSuccess | undefined {
  if (!patched('step-success-writes')) return undefined;
  return (step, success) =>
    markStepSucceeded.executeWithOptions(
      { summary: `Record succeeded: ${STEP_LABELS[step]}` },
      [jobId, step, success],
    );
}
```

A run may wait days for its review and then replay on newer code. `patched()` is false for a run that got past this point before the change, so that run keeps its old path.

## Not obvious from the code

- **No I/O, no Nest, no Zod here.** Side effects are activities, and activity types come in with `import type`. Anything else breaks Temporal's bundle or its replay.
- **`new Date()` is allowed in one place**, a label. The SDK replaces it with workflow time.
- **`captions` can fail without failing the job.** A reviewer can judge a stream without them.
- **Audio files skip the thumbnail and HLS** (`planOutputs`). They get a preview, and captions.
- **`hls_360p` always runs for video**, so even a tiny clip has a stream. Taller renditions are never upscaled.
- **`markRunning` answers with the job's status.** If the API already gave up on the job, the run stops before doing any work.
- **Search attributes are a copy** for finding runs in the Temporal UI. Postgres is the record.
- **Tests that wait at the gate use a plain client.** The time-skipping client would jump to the run's timeout while it's idle.

## Try it

In `process-job.workflow.ts`, replace `patched('captions')` with `true`. New runs behave the same, so what breaks? Then run (about 20 seconds):

```bash
pnpm --filter @repo/worker exec vitest run process-job.workflow
```

<details><summary>What happens</summary>

Three replay tests fail, and new runs pass. The recorded runs have no captions commands in their history, so replaying them no longer matches: a `DeterminismViolationError`. In production, those jobs would be stuck.

</details>

## Related

- The idea: [Workflow orchestration](../../../../concepts/05-workflow-orchestration.md)
- Watching a run: [Temporal UI tour](../../../../docs/temporal-ui-tour.md)
