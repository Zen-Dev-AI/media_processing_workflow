# Design

## Context

- **Who starts runs:**
  - `JobWorkflowStarter` in the API starts one `processJob` run per job, with workflow ID = job ID, from the ingestion service (a redriven set-aside event takes the same path).
  - It passes only `{ jobId }` as the workflow's argument.
- **Where the job's status changes:** `processJob` changes it through activities:
  - `markRunning`;
  - `markAwaitingReview`;
  - `markReviewed` (in the `submitReview` handler);
  - `markFailed`, through `failJob` or the catch-all.

  The media facts arrive from `probeMedia`.

- **No patches yet:** the workflow code uses no `patched()`. Runs can wait at the review gate for days, so any new command in `processJob` must not break their replay.
- **Temporal servers:**
  - **Local:** the dev server (`temporalio/temporal:1.10.1`, `server start-dev` in `docker-compose.yml`), shared by dev and the e2e suite.
  - **Staging:** Temporal Cloud namespace `space1.tm5a6`. We don't create or change Cloud resources from code or scripts.

Checked in the installed `@temporalio/*` 1.27 type definitions:

- the workflow package has `upsertSearchAttributes(SearchAttributeUpdatePair[])`, `upsertMemo`, `setCurrentDetails` and `patched`;
- `WorkflowStartOptions` has `typedSearchAttributes`, `staticSummary` and `staticDetails`;
- `ActivityOptions` has `summary`;
- `defineSearchAttributeKey(name, type)` is in `@temporalio/common`.

## Goals / Non-Goals

**Goals:**

- The Workflows list filters jobs by status, failing step, review decision and media facts.
- Runs and their timelines read in the web app's words.
- No personal data in what Temporal indexes or shows.
- A missing registration is caught when the worker starts, not on the first job.
- In-flight runs are untouched.

**Non-Goals:** reconciler attributes, user attributes, metrics and alerts, tracing, deep links.

## Decisions

### D1. Six attributes, keys defined once

- **One shared module,** `@repo/contracts/workflow-attributes` (no Zod, safe in the workflow sandbox), defines:
  - each key as a plain `{ name, type }` object, which is what the SDK's `SearchAttributeKey` is, so `@repo/contracts` needs no Temporal dependency: `JobStatus` (Keyword), `FailedStep` (Keyword), `ReviewDecision` (Keyword), `HasVideo` (Bool), `SourceHeight` (Int) and `SourceDurationSeconds` (Double);
  - a list of `{ name, type }` pairs for registration and the startup check.
- **Why Keyword and not Text:** Keyword matches exact values, which is what a status or step name needs. Text is for full-text search.
- **Leaving an attribute unset:** an empty update clears it. A run for an audio-only file has `HasVideo = false` and no `SourceHeight`.
- **Considered: one KeywordList of tags** (`status:failed`, `step:hls_720p`). Rejected: typed attributes give range filters on height and duration, and clearer queries.

### D2. Who sets what, and when

| When                       | Where                                  | Attributes / details                                                                                     |
| -------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Run starts                 | API `JobWorkflowStarter`               | `JobStatus=queued`; `staticSummary` = file name; `staticDetails` = job ID, size, content type (Markdown) |
| After `markRunning`        | workflow                               | `JobStatus=running`; details `Processing`                                                                |
| After `probeMedia`         | workflow                               | `HasVideo`, `SourceHeight`, `SourceDurationSeconds`                                                      |
| After `markAwaitingReview` | workflow                               | `JobStatus=awaiting_review`; details `Waiting for review since <time> UTC` (workflow time)               |
| After `markReviewed`       | workflow (update handler)              | `JobStatus=succeeded` or `rejected`, `ReviewDecision`; details `Approved` or `Rejected in review`        |
| After `markFailed`         | workflow (`failJob` and the catch-all) | `JobStatus=failed`, `FailedStep` (when a step caused it); details `Failed at <step>`                     |

- **Each upsert follows the activity that wrote Postgres.** The index never runs ahead of the database, so a filtered list may lag Postgres by one activity, never lead it.
- **The starter needs the file name and size.** It gains a `source` field for the static summary and details. The workflow's arguments stay `{ jobId }`.
- **When the reconciler fails a job,** its run has already ended (terminated or timed out), so its `JobStatus` stays at the last value. The run's own status (`Terminated`) and Postgres tell the real story. That's acceptable for an index.

### D3. Summaries on activity calls

- **Each step's activity call carries `summary`** with the step's label from `STEP_LABELS` (`Thumbnail`, `HLS 360p`, ...).
- **The status-write calls** carry summaries too: `Record running`, `Record failed: thumbnail`, and so on.
- **Per-call summaries:** the HLS calls share one proxy but need different summaries (`HLS 360p`, `HLS 720p`). Checked in 1.27 (task 1.1): `activity.executeWithOptions({ summary }, args)` merges options into one call, so no extra proxies are needed. It's marked experimental.

### D4. Safe for runs in flight: `patched('search-attributes')`

- **The problem:** upserting search attributes adds commands to the run's history. A run that started under the old code would hit those commands during replay, find no matching events in its history, and fail with a nondeterminism error. Jobs can wait at the review gate for days, so this would happen.
- **The fix:**
  - `processJob` calls `patched('search-attributes')` once, at the start, and keeps the result;
  - every `upsertSearchAttributes` call runs only when it's true;
  - `setCurrentDetails` and activity summaries are metadata, not commands, so they need no guard to replay. Current details are guarded anyway, so an old run shows either everything or nothing.
- **Retiring the patch:** once no run from before the change is still open, a later change replaces it with `deprecatePatch`, then removes it. design.md records that, and the tasks don't do it now.
- **Proof:** a replay test with `Worker.runReplayHistory` on a history recorded from today's code, of a run waiting at the gate and then approved, is kept as a fixture. It passes on the new code.

### D5. Registration, and catching a missing one

- **Local:** a `post_start` hook in `docker-compose.yml` runs `temporal operator search-attribute create` once the server is up.
  - Task 1.3 showed that `start-dev --search-attribute` registers only on a new data volume, and does nothing on an existing one. `create` works on both, and repeating it is harmless.
  - Rejected: a one-shot service like `migrate`, because `docker compose up --wait` can treat a container that exits as a failure.
  - That covers dev and e2e.
- **Temporal Cloud:** the developer registers the six once, in the Cloud UI (Namespace → Search attributes) or with `tcld`. `dev/running-locally.md` lists the exact names and types.
- **The worker's startup check:**
  - it runs `client.workflow.count` once per attribute with a value of its type (`JobStatus = ''`, `HasVideo = false`, ...). One query for all six would name only the first problem;
  - the server rejects a query that names an unregistered attribute, or compares one with the wrong type, so the check works the same locally and on Cloud, needing no operator permissions;
  - on rejection, the worker exits with the list of names and types to register.
- **Known limit:** the server accepts an Int query on a Double attribute and the reverse, so the check can't tell those two apart. The docs say to check them by eye.
- **Considered: `OperatorService.listSearchAttributes`.** It gives exact names and types, but whether a namespace API key may call it on Cloud is unverified. The count query only needs the visibility permission the worker already has. Task 1.4 checks both on Cloud and keeps the count query unless the operator call works there too.

### D6. What attributes may contain

- **Allowed:** statuses, step names, decisions, booleans and numbers about the media.
- **Never:** emails, names or user IDs. Jobs aren't owned by users; `reviewed_by` stays in Postgres.
- **The file name** goes only in `staticSummary`. It's visible on the run but not indexed, and the file name is already in the job list for anyone signed in.
- A unit test pins the keys, and the starter's options, so personal data can't slip in.

## Failure modes

| What fails                                                      | What happens                                                                                                                                                                 |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Attribute not registered (new Cloud namespace)                  | The worker exits at startup with the names to register. No job starts against it.                                                                                            |
| Upsert rejected at runtime (registration removed while running) | The workflow task fails and retries. The run stalls, but job data is safe. The worker log and the run's pending workflow task show the error. Re-register, and it continues. |
| Old run replayed on new code                                    | `patched` returns false, the old path runs, and there's no error (D4).                                                                                                       |

## Risks / Trade-offs

- **[Unverified] per-call activity summaries in 1.27** (D3) and **Cloud's operator API with an API key** (D5). Both have fallbacks, and the tasks settle them first.
- **Status in two places.** The attribute can lag Postgres by one activity, by design (D2). The UI tour says "Postgres is the record".
- **Cloud registration is manual.** It happens once per namespace, the docs give the exact list, and the startup check enforces it.

## Migration Plan

1. Recreate the local Temporal container (`docker compose up -d temporal`). Data is kept, and the attributes are registered.
2. For staging, register the six attributes in Temporal Cloud before deploying the new worker. Otherwise the worker refuses to start, and ECS rolls the deployment back to the old task.
3. Deploy. Runs already open finish on the old path.
4. Rollback is safe only while no run started on the new worker is still open. The old code doesn't know the patch, so replaying such a run on it would fail. Once new runs exist, fix forward instead of rolling back.

## Open Questions

None. Tasks 1.1 to 1.4 settle the checks.
