# `reconcile/`

A run that's terminated from outside never runs another line of code, so it can't mark its job failed. Every 2 minutes the reconciler compares open jobs with their Temporal runs and repairs the ones that no longer match.

## Files

| File                                      | What it does                                        |
| ----------------------------------------- | --------------------------------------------------- |
| `reconcile-schedule.ts`                   | Creates or updates the Temporal Schedule at startup |
| `reconcile.activities.ts`                 | Finds open jobs, and repairs one job                |
| `../workflows/reconcile-jobs.workflow.ts` | One pass: calls the two activities                  |

## Data flow

```text
Schedule, every RECONCILE_INTERVAL
  --> open jobs not seen for 2 minutes, longest first, 100 at most
  --> describe each run --> update the job if the run has ended
```

| The run                                | The job becomes                                  |
| -------------------------------------- | ------------------------------------------------ |
| Still running, or never existed        | Unchanged                                        |
| `COMPLETED`                            | `succeeded` or `rejected`, from the run's result |
| `FAILED`                               | `failed`, with the run's message                 |
| `TERMINATED`, `TIMED_OUT`, `CANCELLED` | `failed`: `Processing ended unexpectedly`        |

Its `running` steps then fail too, and its `pending` steps are skipped.

## Key code

### Taking turns

From `reconcile.activities.ts`:

```ts
const rows = await this.db
  .select({ id: jobs.id })
  .from(jobs)
  .where(
    and(OPEN_JOB, lt(LAST_SEEN, sql`now() - ${STALE_AFTER}::interval`)),
  )
  .orderBy(asc(LAST_SEEN), asc(jobs.id))
  .limit(RECONCILE_BATCH_SIZE);
return rows.map((row) => row.id);
```

From `reconcile.activities.ts`:

```ts
private async checked(jobId: string): Promise<ReconcileOutcome> {
  await this.db
    .update(jobs)
    .set({ reconciledAt: sql`now()` })
    .where(this.openJob(jobId));
  return 'unchanged';
}
```

A job waiting for review is open for days and its row doesn't change. Noting when it was last checked moves it to the back of the line. Without that, 100 waiting jobs would fill every batch and hide the broken one.

## Not obvious from the code

- **`reconciled_at` sends no live update.** The database trigger ignores a change to that column alone, or every pass would make browsers refetch.
- **It can't overwrite a finished job.** Its writes match open jobs only.
- **One Schedule per task queue**, so the e2e suite's worker never takes over dev's.
- **Restarting the worker keeps a paused Schedule paused**: the update carries the old state over.
- **Expect up to about 4 minutes** between terminating a run and seeing the job fail: 2 to count as stale, up to 2 for the next pass.

## Try it

In `reconcile.activities.ts`, change `LAST_SEEN` to ``sql`${jobs.updatedAt}` ``. What happens with more than 100 jobs waiting for review? Then run:

```bash
pnpm --filter @repo/worker exec vitest run reconcile.activities
```

<details><summary>What happens</summary>

Two tests fail. The same 100 waiting jobs come back on every pass, and the broken one behind them is never reached.

</details>

## Related

- The idea: [Consistency and idempotency](../../../../concepts/06-consistency-and-idempotency.md), [Failure modes](../../../../concepts/10-failure-modes.md)
