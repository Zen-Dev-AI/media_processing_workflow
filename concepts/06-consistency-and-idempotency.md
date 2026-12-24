# 6. Consistency and idempotency

This is the doc to read twice. Distributed systems rarely fail because a component is down. They fail because two components disagree: a message arrives twice, a retry lands after a newer write, or one system commits while another does not. This doc lists every place where that can happen here and how each one is closed.

## The ground rules

1. **Everything can run more than once.** SQS redelivers messages. Temporal retries activities after timeouts and crashes, sometimes when the first attempt actually succeeded but its result was lost. Browsers retry and reconnect.
2. **Things can arrive late and out of order.** A retry of an old step can land after the job has moved on.
3. **There is no transaction across systems.** Postgres, Temporal, S3 and SQS each commit on their own.

So the design never assumes "this runs once" or "this runs in order". It makes every operation **idempotent** (running it twice has the same effect as once) and every state change **monotonic** (it can only move forward).

## Guarded writes: state machines in SQL

The most important pattern in the codebase. Every status write states, in its `WHERE` clause, which states it may move _from_. A write whose precondition no longer holds matches no row and does nothing (_walking-skeleton D4_).

A failure, for example, is written like this:

```sql illustration
UPDATE jobs
SET status = 'failed', error_message = $2, completed_at = now()
WHERE id = $1
  AND status IN ('queued', 'running', 'awaiting_review');
```

If the job already ended, that updates zero rows, which is normal and not an error. The real writes are in [`activities/`](../apps/worker/src/activities/README.md).

The full table of job transitions:

| Write                   | Sets                                                       | Only when the job is                     |
| ----------------------- | ---------------------------------------------------------- | ---------------------------------------- |
| Ingestion insert        | `queued`                                                   | absent (`ON CONFLICT DO NOTHING`)        |
| `markStartFailed` (API) | `failed`, "Could not start processing"                     | `queued`                                 |
| `markRunning`           | `running`, `started_at` (+ 10 pending steps)               | `queued`                                 |
| `markStepSucceeded`     | `media_metadata` (probe) or `captions_language` (captions) | `running`                                |
| `markAwaitingReview`    | `awaiting_review` (+ `qc_review` running)                  | `running`                                |
| `markReviewed`          | `succeeded` or `rejected`, review columns                  | `awaiting_review`                        |
| `markFailed`            | `failed`, message                                          | `queued`, `running` or `awaiting_review` |

Steps have the same kind of guard, shared by every step write ([`steps/`](../apps/worker/src/steps/README.md)). It has two halves: the step itself must not be final, **and** an open job must exist for it.

The second half (an `EXISTS` on the job) matters: without it, a slow transcode attempt that finishes after the job was already marked `failed` would flip its step to `succeeded` under a failed job.

**Why this pattern instead of the alternatives:**

- **An idempotency-key table** (record "activity X attempt Y done") is more machinery for the same guarantee, and it does not express the business rule.
- **Read, check, then write** in application code has a race window between the read and the write. Two writers both read `running` and both write. A single conditional `UPDATE` is atomic.
- **`SELECT ... FOR UPDATE`** works, but it holds row locks across round trips, and it is easier to get wrong.

The guard **is** the state machine. Reading the `WHERE` clauses tells you every legal transition, and the database enforces them under any concurrency. That is also why these writes are tested against real SQL (PGlite) and never against a mocked query builder. Removing the status check from `markRunning` makes its tests fail at once ([try it](../apps/worker/src/activities/README.md#try-it)).

**Timestamps come from the database** (`now()`), never from workflow code (which cannot read the clock) and never from the application server (whose clock may differ between machines).

## Idempotency keys that already exist

The cheapest idempotency key is one the domain already gives you. This system uses these, and never invents one:

| Operation                  | Natural key                                    | Mechanism                                                                                                                                  |
| -------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Create a job from an event | Job ID, parsed from the object key             | `INSERT ... ON CONFLICT (id) DO NOTHING`                                                                                                   |
| Start the job's run        | Workflow ID = job ID                           | `workflowIdConflictPolicy: 'FAIL'`, `workflowIdReusePolicy: 'REJECT_DUPLICATE'`; "already started" is success                              |
| Create the step rows       | `(job_id, name)` primary key                   | `INSERT ... ON CONFLICT DO NOTHING`                                                                                                        |
| Promote the source         | The keys `uploads/<id>` and `jobs/<id>/source` | Copy then delete. On retry, "upload missing but source present" means it already happened                                                  |
| Write an output            | The derived output key                         | The upload overwrites the same key; a re-encode is not byte-identical but equivalent, and a retried HLS rendition can leave stray segments |
| Spend a refresh token      | The token hash                                 | One conditional `UPDATE ... RETURNING` that matches only an unspent, unrevoked token                                                       |

`promoteSource` deserves a closer look, because copy-then-delete is two operations:

```text
attempt 1: copy uploads/<id> -> jobs/<id>/source   ok
           delete uploads/<id>                       crash before the result is reported
attempt 2: copy uploads/<id>  -> NotFound
           HEAD jobs/<id>/source -> present         => already promoted, succeed
```

If both are missing, the file is truly gone, which is a non-retryable `SourceMissing` failure.

## The dual-write problem

Any time one operation must change **two systems**, there is a moment when one has changed and the other has not. This system has four such places. Here is each one, and how it is handled.

### 1. The upload consumer: insert the job, then start the run

```text
INSERT job (queued)   -- Postgres commits
start processJob       -- Temporal call can fail or time out
DELETE message         -- SQS
```

- **The start fails:** the message is not deleted, SQS redelivers it, the insert is a no-op and the start is tried again. This is the outbox pattern's guarantee, with SQS as the outbox.
- **The process crashes after the start, before the delete:** redelivery, then "already started", which counts as success.
- **The start times out, but Temporal did start the run, and the attempts run out.** The API marks the job `failed` while a run exists. The run's `markRunning` is a no-op, because `failed` is final, and it returns the status it found. The workflow sees the job is not `running` and fails at once with `Job is failed; processing skipped`: no upload promoted, no transcodes, no run left waiting at the review gate (_stop-run-for-ended-job_). Before that change, the run did all the work with every write ignored and then waited for a review forever. The user sees `failed` for a start that actually succeeded. This window is **accepted and documented**.

The textbook fix is a **transactional outbox**: insert the job _and_ a "start workflow" row in one Postgres transaction, and have a relay start runs from that table, retrying until success. It removes the window at the cost of a relay process. Alternatively, Temporal itself can be the first writer: start the workflow first and let it create the job row in an activity, so Temporal is the only system the consumer writes to. Both are good interview answers. The current design keeps the simpler path because the window needs a start that reaches Temporal but times out, five times in a row.

### 2. The workflow and Postgres

The workflow decides, and activities write Postgres. Between "Temporal recorded the decision" and "Postgres has the status" there is always a gap:

- **Normal case:** the write lands milliseconds later.
- **Postgres is down:** the status activity retries until it succeeds. The UI lags, then catches up. A step's success is one of these writes, so finished work is never repeated. Only a step's start and error writes can be lost, and the success write fills in the start.
- **The run ended from outside** (terminated in the UI): no more writes will come. The **reconciler** compares the job with the run's real status and writes the outcome ([Workflow orchestration](05-workflow-orchestration.md#reconciliation-the-safety-net)).

So job status is **eventually consistent** with the run, with a bound: a run ending normally is reflected within seconds, and an abnormal ending within about two reconcile intervals.

### 3. Step activity: upload an output, then mark it succeeded

The workflow marks a step `succeeded` only **after** the activity uploaded its file and completed. Since output existence is derived from step status ([Data model](03-data-model.md#no-job_outputs-table)), the API never returns a link to a file that is missing. The reverse can happen: a file is uploaded, then the worker dies before the activity completes. That leaves a file in S3 that nothing points to yet. Since keys are deterministic, the retry overwrites it. An extra object is harmless. A missing one would be a broken link.

**Order your writes so that a crash between them leaves a harmless state.** That one rule covers most dual writes: write the thing that is safe to orphan first, and the pointer to it second. HLS follows the same rule: segments are uploaded before their playlist.

### 4. The review: the API, Temporal and Postgres

The decision passes through three systems. The API calls `executeUpdate` and waits. Temporal runs the validator. The handler writes Postgres through `markReviewed`. Only then does the workflow return the result to the API. The API's `200` therefore means "recorded in both". If Temporal is unreachable the API answers `503` and nothing changed, so the user simply tries again. If Temporal is only slow, or Postgres is down, the Update may already be accepted when the 10-second wait ends: the API still answers `503`, a retry gets `409`, and the job reaches its final status once `markReviewed` succeeds ([Workflow orchestration](05-workflow-orchestration.md#the-review-gate)).

## Races, and how each one is closed

| Race                                                 | Without protection                                              | Closed by                                                                                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Two deliveries of one upload event                   | Two jobs or two runs                                            | PK insert and workflow ID policy                                                                                                    |
| A late retry of a step after the job failed          | Step flips to `succeeded` under a failed job                    | The `EXISTS open job` part of the step guard                                                                                        |
| A step retry after it already succeeded              | Status bounces back to `running`                                | Final step statuses are excluded by the guard                                                                                       |
| The reconciler and a late status write               | The reconciler overwrites a just-written final status           | The reconciler's guard only touches open jobs (broader than one transition, but never a final status)                               |
| A review arrives before `awaiting_review` is written | `markReviewed` guard does not match, so the decision is lost    | The gate opens first; the handler waits for `awaitingReviewRecorded`                                                                |
| Two review clicks                                    | Two decisions                                                   | `decision` set before the first `await`, so the second Update's validator refuses it                                                |
| Two tabs refresh with one token                      | Both succeed, and the token is spent twice                      | A single conditional `UPDATE`; the loser counts as reuse (see [Security](09-security.md))                                           |
| An SSE event and the page's first fetch              | The page shows data from before the change, and never refetches | The client refetches when the stream opens, and cancels fetches that started before the change ([Live updates](07-live-updates.md)) |
| Concurrent progress writes from 4 transcodes         | Lost updates in a shared JSON document                          | One row per step                                                                                                                    |

## Consistency levels, per read

Different reads need different guarantees, and naming them is a useful interview habit:

| Read                             | Guarantee                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /jobs`, `GET /jobs/:id`     | Strongly consistent with Postgres; eventually consistent with Temporal (seconds).                      |
| Output links                     | Never point at a missing file (derived from `succeeded` steps).                                        |
| SSE events                       | Best effort, at most a few hundred milliseconds late. Missed events are covered by resync and refetch. |
| Set-aside event count            | Approximate (SQS counts lag a few seconds).                                                            |
| `POST /jobs/:id/review` response | Read-your-writes: the returned job already has the decision.                                           |

## Exactly-once effects: a summary

| Effect                  | Delivery underneath        | How it becomes exactly-once                     |
| ----------------------- | -------------------------- | ----------------------------------------------- |
| One job per upload      | SQS at-least-once          | Natural key insert                              |
| One run per job         | Starts retried through SQS | Workflow ID reuse policy                        |
| One status transition   | Activities at-least-once   | Guarded `UPDATE`                                |
| One review decision     | Clicks, retries            | Update validator, then a guarded write          |
| One output file per key | Activity retries           | Deterministic keys, so overwrites are identical |

None of this uses distributed transactions, two-phase commit or locks. It is natural keys, conditional writes and careful ordering, which is how most real systems at scale do it.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>What is a guarded write, and why is it better than read-then-write?</strong></summary>

A conditional `UPDATE` whose `WHERE` names the allowed previous states: `SET status='failed' WHERE id=$1 AND status IN ('queued','running','awaiting_review')`. It is atomic, so no race between reading and writing. It is idempotent, because a repeat matches nothing. And it is monotonic, because final states can never be left. The set of `WHERE` clauses _is_ the state machine.

</details>

<details>
<summary><strong>Describe a dual-write problem in this system and how you would fix it properly.</strong></summary>

The upload consumer inserts the job in Postgres and then starts a Temporal run. If the start times out but actually succeeded, and the attempts run out, the job is `failed` while a run exists. A **transactional outbox** fixes it: write the job and a "start" record in one transaction, and have a relay start runs until it succeeds. Alternatively, make Temporal the first writer, with the workflow creating the job row in an activity. Until then, limit the damage: here the run's first activity reports the job's status, and a run whose job already ended stops before doing any work.

</details>

<details>
<summary><strong>A late retry of a transcode finishes after the job has already failed. What stops it from marking its step succeeded?</strong></summary>

The shared step guard requires the step to be non-final **and** its job to be non-final (`EXISTS` an open job). The late write matches no row.

</details>
