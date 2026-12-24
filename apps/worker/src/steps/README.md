# `steps/`

How each step's row in `job_steps` gets written, and the one guard all those writes share.

## Files

| File               | What it does                                                    |
| ------------------ | --------------------------------------------------------------- |
| `step-recorder.ts` | Used by activities: records an attempt's start, error, progress |
| `step-writes.ts`   | The shared guard, and the write that ends a step as succeeded   |

| What happened            | Written by   | Why                                                             |
| ------------------------ | ------------ | --------------------------------------------------------------- |
| An attempt started       | The activity | Only it sees each attempt. Best effort                          |
| An attempt went wrong    | The activity | Same. The step stays `running`, since a retry may follow        |
| The step succeeded       | The workflow | It can wait out a database outage; an activity has few attempts |
| The step failed for good | The workflow | Only it knows no attempt follows                                |

## Key code

### The guard

From `step-writes.ts`:

```ts
return and(
  eq(jobSteps.jobId, jobId),
  inArray(jobSteps.name, [...steps]),
  notInArray(jobSteps.status, [...FINAL_STEP_STATUSES]),
  exists(
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.id, jobSteps.jobId),
          notInArray(jobs.status, [...FINAL_JOB_STATUSES]),
        ),
      ),
  ),
)!;
```

A step changes only while it's open **and** its job is open. The second half stops a slow retry from updating a step after the job has ended.

### Recording never blocks the work

From `step-recorder.ts`:

```ts
try {
  // The first attempt's start time is kept, and so is a previous
  // attempt's error, until the step succeeds (spec "Step retried after
  // an error").
  await withinTimeout(
    this.update(jobId, step, {
      status: 'running',
      attempt,
      progress: reportsProgress(step) ? 0 : null,
      startedAt: sql`coalesce(${jobSteps.startedAt}, now())`,
    }),
  );
} catch (err) {
  // The work matters more than its record, which the success write fills
  // in later (D2). A query that Postgres refused is a bug, though.
  if (!isUnreachable(err)) throw err;
  this.logger.warn(
    `Job ${jobId} ${step}: start not recorded: ${String(err)}`,
  );
}
const result = await this.recordError(jobId, step, work);
return { result, stepAttempt: { attempt, startedAt } };
```

If Postgres can't be reached within 5 seconds, the transcode runs anyway. An error Postgres itself returned is a bug, so that one is thrown.

## Not obvious from the code

- **The success write fills the gaps.** It carries the attempt number and start time, in case an outage lost the start write.
- **What a step found is saved with its success**, in one transaction: the probe's metadata, the captions' language.
- **The step's own error always wins.** If recording an error fails, that second failure is only logged. Otherwise a permanent error would look like a database error and be retried.
- **`succeed()` in the recorder is for old runs only.** It goes away with the workflow's `step-success-writes` patch.

## Try it

In `step-writes.ts`, delete the line `notInArray(jobs.status, [...FINAL_JOB_STATUSES]),`. Which writes now get through? Then run:

```bash
pnpm --filter @repo/worker exec vitest run src/steps job-status
```

<details><summary>What happens</summary>

Eight tests fail. Steps of succeeded, rejected and failed jobs can change again after a late retry.

</details>

## Related

- The idea: [Guarded writes](../../../../concepts/06-consistency-and-idempotency.md#guarded-writes-state-machines-in-sql)
