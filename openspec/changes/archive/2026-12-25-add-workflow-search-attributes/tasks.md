# Tasks

No database or API contract changes. The order: checks, the shared keys, the local server, the API starter, the workflow, the worker check, the docs, then verification. Nothing here creates or changes Temporal Cloud resources: the developer registers the attributes there (task 5.2).

## 1. Checks before building

- [x] 1.1 In `@temporalio/workflow` 1.27, find how to give one activity call its own options (summary) without a new proxy. If there's no way, plan one proxy per HLS rendition (design.md D3).
- [x] 1.2 Record a replay fixture from today's code. On the local dev stack, upload `test-fixtures/media/clip.mp4`, approve the job, and export its run's history (`temporal workflow show -w <id> -o json`) to `apps/worker/src/workflows/fixtures/process-job-before-search-attributes.json`. Then do the same for a run that was waiting at the gate. Keep both fixtures under 100 KB.
- [x] 1.3 Check that `temporal server start-dev --search-attribute Name=Type` registers on an existing data volume, and that restarting with the same flags is harmless.
- [ ] 1.4 Check against the staging Temporal Cloud namespace, read-only, with the existing API key:
  - whether `client.workflow.count` with an unregistered attribute fails with a clear error;
  - whether `operatorService.listSearchAttributes` works with the key.

  Record both in design.md D5. Don't register anything.

  **Not checked** (2026-12-25): it needs the staging stage's Temporal Cloud namespace and a working API key. Staging was destroyed on 2026-12-21 and its key's secret deleted, and the project is closing without another deploy. The startup check was only proven against the local server. Do this before staging is deployed again.

## 2. Shared keys

- [x] 2.1 `@repo/contracts/workflow-attributes` (no Zod): the six keys as plain `{ name, type }` objects, the registration list, and the startup queries. Unit tests pin the names, types, and that no key holds personal data.

## 3. Local Temporal server

- [x] 3.1 `docker-compose.yml`: register the six in a `post_start` hook (not `start-dev` flags, see 1.3), with a comment pointing at the shared module. Recreate the container and confirm with `temporal operator search-attribute list`.

## 4. API and worker

- [x] 4.1 `JobWorkflowStarter`: take the source's file name, size and content type, and pass `typedSearchAttributes` (`JobStatus=queued`), `staticSummary` and `staticDetails`. Update its caller in the ingestion service, and the tests (options, and no email in any field).
- [x] 4.2 `processJob`:
  - call `patched('search-attributes')` once;
  - upsert the attributes and set current details at each point in design.md D2;
  - add activity summaries (D3).

  Workflow tests with the time-skipping environment check the attributes after running, review, rejection, failure at a step, and an audio-only source.

- [x] 4.3 Replay tests: both fixtures from 1.2 replay on the new code with `Worker.runReplayHistory`, without errors.
- [x] 4.4 Worker startup check (design.md D5): run the count query, and stop with the missing names and types when it's rejected. Unit tests with a stubbed client.

## 5. Docs

- [x] 5.1 `dev/temporal-ui-tour.md`:
  - a "Find a job" section with ready queries (waiting for review over a day, failures by step since a time, 1080p and above, rejected this week);
  - a short "debugging a job" walkthrough using the summary, details and timeline labels;
  - remove "search attributes" from "What this project could add later".
- [x] 5.2 `dev/running-locally.md`: in the staging section, the one-time Temporal Cloud registration (the six names and types, in the Cloud UI or with `tcld`), and a troubleshooting row for the worker's startup error.
- [x] 5.3 `dev/architecture.md` and `system-design/05-workflow-orchestration.md`: a short note on search attributes as a debugging index (Postgres is the record), and on the patch.

## 6. Verification

- [x] 6.1 `pnpm turbo build`, `typecheck`, `lint`, `format:check`, `test`.
- [x] 6.2 Locally: recreate Temporal, upload a clip, and in the Temporal UI filter `JobStatus = 'awaiting_review'`. Check the summary, the current details and the timeline labels. Approve, then filter `ReviewDecision = 'approve'`.
- [x] 6.3 Start the worker against a namespace without the attributes (a throwaway namespace on the local server: `temporal operator namespace create`), and confirm it exits with the list.
- [x] 6.4 Run e2e on the `e2e` stage.
- [x] 6.5 `openspec validate add-workflow-search-attributes --strict`.
