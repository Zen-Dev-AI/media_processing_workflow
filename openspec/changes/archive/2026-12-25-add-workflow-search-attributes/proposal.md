# Proposal

## Why

In the Temporal UI, every job's run looks the same: workflow type `processJob`, a UUID, and `Running` or `Completed`. To find something specific, like jobs waiting for review for a week, the job whose 720p rendition keeps failing, or jobs from 4K sources, someone has to query Postgres for IDs and paste them in one by one. The Workflows list can't filter on anything about the job itself. The timeline also shows activity names such as `createHlsRendition`, not what each call was for.

Production teams fix this with **search attributes** (indexed, typed fields on each run that the Workflows list can filter on) and **summaries** (readable text on the run and on each activity in its timeline). It's a small change. It makes the Temporal UI tour's queries work for real, and it's how on-call finds a job during an incident.

## What Changes

- **Six custom search attributes on every `processJob` run:**

  | Attribute               | Type    | Value                                            |
  | ----------------------- | ------- | ------------------------------------------------ |
  | `JobStatus`             | Keyword | the job's status, kept up to date at each change |
  | `FailedStep`            | Keyword | the step that failed the job, when one did       |
  | `ReviewDecision`        | Keyword | `approve` or `reject`                            |
  | `HasVideo`              | Bool    | whether the source has a video stream            |
  | `SourceHeight`          | Int     | the source's height in pixels                    |
  | `SourceDurationSeconds` | Double  | the source's length                              |
  - The API sets `JobStatus=queued` when it starts the run.
  - The workflow updates the attributes as the job moves.
  - Postgres stays the source of truth: the attributes are an index for finding runs, not the record.

- **Readable runs:**
  - Each run has a static summary: the file name.
  - Each run publishes current details at each phase, such as `Waiting for review since 10:26 UTC`.
  - Each activity call has a summary shown in the timeline, such as `HLS 360p`.
- **No personal data:** only IDs and media facts, never emails or names. The file name appears only in the summary, which isn't searchable.
- **Registration everywhere:**
  - The local Temporal dev server registers the attributes at startup (`docker-compose.yml`), which also covers the e2e suite.
  - For Temporal Cloud, the docs give the developer a one-time registration step.
  - The worker checks at startup that the attributes exist, and stops with the names to register if any are missing.
- **Safe for runs already in flight:** the new workflow code is behind a Temporal patch, so runs started before the change replay exactly as before.
- **Docs:** the Temporal UI tour gains ready-to-paste queries and a "debugging a job" walkthrough.

## Capabilities

### New Capabilities

- `workflow-observability`: what a job's workflow run exposes for finding and understanding it in Temporal: search attributes, summaries and current details, and what they may contain.

### Modified Capabilities

None. Job behavior, the API and the web app are unchanged.

## Impact

- **Contracts:** none. The attribute keys live in a small shared module that the API's starter and the worker's workflow code both import (`@repo/contracts/workflow-attributes`, with no Zod, like `steps`).
- **API:** `JobWorkflowStarter` passes `typedSearchAttributes`, `staticSummary` and `staticDetails`.
- **Worker:**
  - `processJob` upserts attributes and sets current details behind `patched('search-attributes')`;
  - activity summaries on its calls;
  - a startup check of registered attributes.
- **Local stack:** `docker-compose.yml` registers the attributes in a `post_start` hook (Compose 2.30 or later). Recreating the Temporal container keeps its data volume.
- **Temporal Cloud (staging):** six attributes registered on the namespace by the developer, documented step by step. Nothing here creates or changes Cloud resources by itself.
- **Cost:** each upsert is a Temporal Cloud action, about 5 per job. That's negligible.
- **Out of scope:**
  - attributes on `reconcileJobs`;
  - per-user attributes (jobs aren't owned by users);
  - dashboards and alerts on Temporal metrics;
  - OpenTelemetry tracing;
  - deep links from the web app to the Temporal UI.
