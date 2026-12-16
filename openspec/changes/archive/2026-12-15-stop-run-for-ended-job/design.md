# Design

## Context

See proposal.md (Why) for the problem. The relevant current state:

- **The API gives up on a start.** `IngestionService` marks the job `failed` with `Could not start processing` after `INGESTION_MAX_START_ATTEMPTS` deliveries. It uses a guarded `queued → failed` update (`markStartFailed`). Each start has a 5-second deadline (`START_DEADLINE_MS`), so a start can time out at the client after Temporal has already accepted it.
- **The workflow does not check `markRunning`'s outcome.** `processJob` calls `markRunning(jobId)` first. That activity updates `queued → running`, then reads the job's status in the same transaction and inserts the nine `pending` step rows only if the status is `running`. It returns `void`, so the workflow continues whatever happened.
- **Every later write is guarded and harmless.** On a final job each one matches no row, and the review gate never opens in Postgres. The run then waits at the gate forever. `markAwaitingReview` changes nothing, but the workflow still sets `awaitingReviewRecorded` and waits in `condition()`.
- **The reconciler cannot see it.** It checks only jobs that are `queued`, `running` or `awaiting_review`.
- **Runs may be in flight when this ships.** Their histories hold a completed `markRunning` whose result is empty.

## Goals / Non-Goals

**Goals:**

- A run whose job is not `running` after `markRunning` does no media work and closes promptly.
- The job's record stays exactly as the API left it.
- Runs already in flight replay without a non-determinism error.

**Non-Goals:**

- Detecting a job that ends _during_ processing (for example, the reconciler failing it while transcodes run). Each step's writes are already guarded. Stopping running activities early would need cancellation, which is a separate change.
- Temporal workflow versioning (`patched()`, worker deployment versions) as a general mechanism.

## Decisions

### D1. `markRunning` returns the job's status after its update

The activity already reads the status inside its transaction to decide whether to insert step rows. It now returns that value: `Promise<JobStatus | null>`, with `null` when no job row exists.

- `running` covers both the first call and a retry after a lost response (the job is already running), so a retried activity still says "continue".
- **Alternative: return a boolean (`isRunning`).** Simpler, but the workflow could then only say "not running". With the status, the run's failure message can name the reason (`Job is failed; processing skipped`), which is what an operator sees in the Temporal UI.
- **Alternative: a separate `getJobStatus` activity before `markRunning`.** That adds an activity per run and a race between the read and the update. The transaction already holds the answer.
- **Alternative: throw from `markRunning` when the job is not running.** Activities that throw are retried unless marked non-retryable, and this case is not a failure of the activity. A return value keeps the decision in the workflow, where control flow belongs, and keeps the activity a plain guarded write.

### D2. The workflow fails the run, non-retryably, without writing anything

After `markRunning`, if the status is a value other than `running`, `processJob` throws `ApplicationFailure.create({ type: 'JobNotRunnable', message: 'Job is <status>; processing skipped', nonRetryable: true })`. The status is `missing` when the result is `null`. Its catch block rethrows this type without calling `markFailed`, as it already does for `StepFailed`.

- **Why fail rather than complete:** the job is `failed`, and a failed run says the same thing in the Temporal UI. `ProcessJobResult` describes a reviewed job (`succeeded` or `rejected`), and returning one here would claim a decision that never happened.
- **Why not call `markFailed`:** the job is already final, so the write would be a no-op. A missing job has nothing to write. Skipping it keeps the run's history to one activity.
- **Alternative: `markFailed` with a new message.** That would overwrite nothing (the guard holds) and would only add a useless activity. Changing the job's message would also break the spec's "Final statuses do not change".
- **Effect on the reconciler:** none. The job is final, so the reconciler never looks at it. If it did, a `FAILED` run maps to `failed`, which agrees.
- **No step records:** `markRunning` inserts steps only for a `running` job, so the job page keeps "no step details" and nothing is skipped or failed.

### D3. Runs in flight replay unchanged: an empty result means "continue"

A run that started before this change recorded `markRunning`'s result as empty. On replay with the new code, that result decodes as `undefined`. If the new check treated `undefined` as "not running", the replayed run would throw where its history shows `promoteSource` being scheduled, which is a non-determinism error. So the check stops only for an explicit result:

```ts
const status = await markRunning(jobId);
// undefined: recorded before markRunning returned a status; continue as before.
if (status !== undefined && status !== 'running') {
  throw ApplicationFailure.create({ type: JOB_NOT_RUNNABLE, ... });
}
```

`null` (job missing) is explicit and stops, because a payload of `null` is distinct from no payload.

- **Alternative: `patched('stop-run-for-ended-job')`.** That is Temporal's standard tool, and it would work. But it leaves a marker in every new history and a branch to remove later (`deprecatePatch`). The `undefined` check gives the same safety with no marker, because the old and new activity results are distinguishable on their own.
- **Alternative: finish or terminate in-flight runs before deploying**, which is the project's current practice (pipeline Migration Plan). That still applies, and D3 makes it unnecessary for this change. A learning point for the system design docs: a change to a workflow's _inputs from activities_ can often be made replay-safe by designing the new value so that the old one means "old behavior".
- A unit test replays a history recorded with the old `void` result (or simulates it with a mock that returns `undefined`) and checks that the run continues.

## Failure modes

| Situation                                                    | What happens                                                                          | Job                                               | What the user sees            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------- |
| Start timed out but succeeded; the API marked the job failed | `markRunning` returns `failed`; the run fails non-retryably (`JobNotRunnable`)        | Unchanged: `failed`, `Could not start processing` | The same failed job; no steps |
| Job row missing (not expected in practice)                   | `markRunning` returns `null`; the run fails with `Job is missing; processing skipped` | none                                              | nothing                       |
| `markRunning` cannot reach Postgres                          | The activity retries until it succeeds (unchanged)                                    | Unchanged until then                              | Delay only                    |
| `markRunning` retried after a lost response                  | Returns `running`; the run continues (unchanged)                                      | `running`                                         | Normal processing             |
| A run in flight from before the change                       | Replays with an empty result and continues                                            | Normal processing                                 | Normal                        |

The upload stays in the landing bucket, because it is never promoted, and expires after a day like any abandoned upload. No external service, interface or IAM permission changes.

## Risks / Trade-offs

- [The `undefined` compatibility branch stays in the code] → One documented line. It can be removed once no run from before this change can still be in flight, which on a dev stage is immediately after deploying.
- [A job in an unexpected non-running state (`awaiting_review`) at `markRunning` would stop the run] → Not reachable: `markRunning` is the run's first activity, and `REJECT_DUPLICATE` allows one run per job. Stopping is still the safe choice, because a second run must not process a job that another run moved on.
- [The orphan run still exists briefly] → It closes within one activity call, so Temporal's retention removes it like any closed run.

## Migration Plan

1. Deploy the worker. No database migration, contract or API change.
2. In-flight runs need no action (D3).
3. Rollback: revert the worker. Runs that already failed with `JobNotRunnable` stay failed, and their jobs were already `failed`.
