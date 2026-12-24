# 3. Data model

A system design is mostly a data design: what is stored, where, who writes it, and which copy wins when two disagree. This system keeps state in four places, and each fact has exactly one home.

| Store        | Holds                                                         | Written by                                       | Read by                                         |
| ------------ | ------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------- |
| **Postgres** | Users, refresh tokens, jobs, job steps, review decisions      | API (users, tokens, job insert), worker (status) | API (every read the UI makes)                   |
| **Temporal** | Each run's event history, pending timers and tasks, schedules | Temporal itself, driven by workflow code         | Worker, reconciler, operators                   |
| **S3**       | Upload bytes, source files, outputs                           | Browser (uploads), worker (sources, outputs)     | Worker, API (playlists), browser (signed links) |
| **SQS**      | Upload events in flight, and set-aside events                 | S3, redrive                                      | API                                             |

## Why Postgres is the source of truth

Temporal already records everything a run did. So why keep status in Postgres too? (_walking-skeleton D3_)

- **The UI needs relational queries.** "Newest jobs first", joins to users and reviews, and later filters and pagination. Temporal's visibility API supports a subset of this through search attributes, but it is built for operators, not product queries.
- **Data outlives runs.** Temporal removes workflow history after a retention period. Job records, reviews and metadata must stay.
- **Decoupling.** The API and web app never depend on Temporal's data model. Temporal could be down, replaced or migrated and the jobs pages would still work.
- **One writer per fact.** The workflow decides _when_ status changes. Activities _write_ it. Nothing else changes status, apart from two narrow exceptions: the API marks a job `failed` when its run could not be started, and the reconciler repairs runs that ended from outside. Both are guarded: the API's write only moves `queued → failed`, and the reconciler's only touches open jobs, so neither can overwrite a final status.

The cost is two systems that can drift apart: a run can end while its job still says `running`. The design closes that gap with guarded writes, retry-until-success status activities and a reconciler. [Consistency and idempotency](06-consistency-and-idempotency.md) covers this in depth.

## Entity-relationship diagram

```mermaid
erDiagram
  users ||--o{ refresh_tokens : "has sign-ins"
  users |o--o{ jobs : "reviewed (reviewed_by)"
  jobs ||--|{ job_steps : "has exactly 10 steps once running"

  users {
    uuid id PK
    text email UK "trimmed, NFC, lower-cased"
    text password_hash "scrypt"
    timestamptz created_at
  }
  refresh_tokens {
    text id PK "SHA-256 of the token"
    text family_id "one sign-in"
    uuid user_id FK "cascade delete"
    timestamptz expires_at
    timestamptz family_expires_at
    timestamptz used_at "null until spent"
    boolean revoked
    jsonb claims
  }
  jobs {
    uuid id PK "also the workflow ID"
    varchar status "JobStatus"
    text error_message "one safe line, max 500"
    timestamptz created_at "indexed with id, for paging"
    timestamptz updated_at
    timestamptz started_at
    timestamptz completed_at
    text source_key "jobs/{id}/source"
    text source_filename
    bigint source_size_bytes
    text source_content_type
    jsonb media_metadata "set by probe"
    varchar captions_language "set by captions, e.g. en-US"
    varchar review_decision "approve or reject"
    text review_note
    timestamptz reviewed_at
    uuid reviewed_by FK "set null on delete"
    timestamptz reconciled_at "last found alive by the reconciler"
  }
  job_steps {
    uuid job_id PK,FK "cascade delete"
    varchar name PK "StepName"
    varchar status "StepStatus"
    int attempt "0 until it runs"
    smallint progress "0-100, transcodes only"
    timestamptz started_at
    timestamptz completed_at
    text error_message
    timestamptz updated_at
  }
```

The schema is in `packages/db/src/schema.ts`. Status columns are typed from the contracts, so TypeScript rejects an unknown status at every write site:

```ts
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    status: varchar('status', { length: 20 })
      .$type<JobStatus>()
      .notNull()
      .default('queued'),
    // ...
    mediaMetadata: jsonb('media_metadata').$type<MediaMetadata>(),
    reviewDecision: varchar('review_decision', {
      length: 10,
    }).$type<ReviewDecision>(),
    // ...
  },
  (table) => [
    // GET /jobs pages newest first by (created_at, id), read backward.
    index('jobs_created_at_id_idx').on(table.createdAt, table.id),
    // The reconciler's queue: open jobs by when they were last seen alive.
    index('jobs_reconcile_due_idx')
      .on(sql`greatest(updated_at, reconciled_at)`)
      .where(sql`status in ('queued', 'running', 'awaiting_review')`),
  ],
);
```

## Design decisions, table by table

### `jobs`: the ID is reserved before the row exists

The job ID is generated by `POST /uploads` (`randomUUID()`), used in the upload key (`uploads/<jobId>`), and only becomes a row when the upload event is handled. Three things follow:

- **No orphan rows.** A user who requests an upload and never sends the file leaves nothing behind (_ingestion D5_).
- **Idempotency for free.** The key carries the ID, so every delivery of the same event computes the same ID, and `INSERT ... ON CONFLICT (id) DO NOTHING` creates the job at most once.
- **One ID everywhere.** The same UUID is the job's primary key, its Temporal workflow ID, its storage prefix and its URL. Debugging means following one string across every system.

The tradeoff: anyone holding an upload permission chooses nothing (the key is fixed by the signature), but the ID is visible to the client before the job exists. That is harmless, because a job can only be created from an object at exactly that key.

### `jobs.status`: a `varchar`, not a Postgres enum

A native enum is stricter, but adding or renaming a state needs an `ALTER TYPE` migration, and enum changes are awkward inside transactions. A `varchar(20)` typed with `.$type<JobStatus>()` gives compile-time safety at every write, and adding `awaiting_review` and `rejected` was a code change, not a migration (_walking-skeleton D10_).

The honest gap: the database itself would accept `'bogus'`. A `CHECK (status IN (...))` constraint would close it at the cost of a migration whenever the list changes. Today every write goes through typed Drizzle code, so this was judged not worth it yet.

### `jobs.media_metadata`: JSONB instead of ten columns

ffprobe's summary (container, first video stream, first audio stream) is about ten mostly-null fields that are always read together and never queried individually. A typed JSONB column avoids a migration per new field and a pile of nullable columns (_ingestion D11_). If the product needed "find all 4K jobs", an expression index on `(media_metadata->'video'->>'height')` would cover it without a schema change. The raw ffprobe output is not stored, because it is large and can be regenerated by probing again.

### `jobs` review columns: the decision lives on the job

The review is a 1:1 fact about the job, so it is four columns on `jobs` rather than a table. `reviewed_by` references `users` with `ON DELETE SET NULL`: deleting a user must not delete the record that a job was approved. The reviewer's ID is stored but not returned by the API yet, because the app has one user.

### `job_steps`: one row per step, not a JSON column

The step records could have been a `steps` JSONB array on `jobs`. That was rejected (_pipeline D2_):

- **Concurrent writers.** Up to four transcodes report progress at the same time. With one JSON document per job, every progress write would rewrite the same row and race to read, modify and write the array. With one row per step, each writer updates its own row and there is nothing to merge.
- **Simple guards.** "This step is not final, and neither is its job" is a plain `WHERE` on one row ([Consistency](06-consistency-and-idempotency.md#guarded-writes-state-machines-in-sql)).
- **A natural key.** `PRIMARY KEY (job_id, name)` makes creating the rows idempotent: `markRunning` inserts all ten with `ON CONFLICT DO NOTHING`, so a retried activity cannot duplicate them.

The rows exist only once a job is running. A job that failed to start, or one created before the step graph existed, has no steps, and the API returns `steps: []`.

### No `job_outputs` table

Where is "the list of outputs a job has"? There is no table for it, on purpose (_pipeline D2_):

- Every output key is **derived** from the job ID (`thumbnailKey(id)`, `hlsRenditionPlaylistKey(id, '720p')`).
- An output **exists exactly when its step succeeded**, because the step activity uploads the file before the step is marked `succeeded`.

So the API answers `GET /jobs/:id` without listing or HEAD-ing S3, and without a second table that could disagree with the steps. This is "derive, don't store": every stored copy of a derivable fact is a future inconsistency.

### `refresh_tokens`: hashes, families and once-only spends

- The primary key is the token's **SHA-256**, never the token. A database leak does not leak usable sessions.
- A **family** is one sign-in. Every refresh spends a token and issues its successor in the same family. If a spent token is presented again, it was stolen or replayed, and the whole family is revoked.
- `family_expires_at` is the absolute limit (7 days from sign-in), however often the family rotates.
- Spending is a single conditional `UPDATE ... RETURNING` statement (revoking a family is a plain `UPDATE` by `family_id`), so two concurrent refreshes with the same token cannot both win, even across API instances (_authentication D3_). See [Security](09-security.md#refresh-token-rotation-with-reuse-detection).

## Object storage layout

Keys are computed by helpers in `packages/contracts/src/uploads.ts`, so the API, worker and tests agree on the layout without storing paths:

```text
ingest bucket (landing, objects expire after 1 day)
└── uploads/<jobId>                      one object per upload permission

media bucket (long-term)
└── jobs/<jobId>/
    ├── source                           promoted from uploads/<jobId>
    └── outputs/                         the only prefix the API may read
        ├── thumbnail.jpg
        ├── preview.mp4                  video/mp4, or audio/mp4 for audio sources
        └── hls/
            ├── master.m3u8              lists the renditions that were made
            ├── 360p/index.m3u8
            ├── 360p/segment_00000.ts …
            ├── 720p/…
            └── 1080p/…
```

The choices behind it:

- **Keys never contain the user's filename.** The filename travels as object metadata (`x-amz-meta-original-filename`, URL-encoded because S3 metadata must be ASCII). Keys need no escaping, cannot collide, and cannot be used for path tricks (_ingestion D4_).
- **Two buckets, not one.** The landing bucket is a scratch area that cleans itself with a lifecycle rule. The alternative, one bucket with tag-based expiry ("tag uploads pending, untag when promoted"), turns a missed untag into a deleted source file (_ingestion D4_).
- **`outputs/` is an IAM boundary.** The API's role may `GetObject` on `jobs/*/outputs/*` only. It can sign links to outputs, but it can never read or sign a source file (_pipeline D2, D7_).
- **The prefix per job** makes cleanup, cost reporting and a later retention policy a single prefix operation.

## Migrations

Drizzle generates SQL migrations from the schema (`pnpm db:generate`). Triggers are not part of Drizzle's schema model, so the notification triggers are hand-written custom migrations (`0005_notify_job_changed.sql`, then `0006_notify_job_changed_parts.sql`, which replaces only the function body). Migrations are applied with `pnpm db:migrate` (`runMigrations()` in `@repo/db`) before the apps start. The apps never migrate on their own, so a deploy has a clear "migrate, then roll out" order. That matters once several API instances start at the same time.

Two lessons from the history:

- **Adding `NOT NULL` columns to a table with rows needs a plan.** When jobs gained their source columns, the migration started with `DELETE FROM jobs;` because the earlier placeholder rows could not satisfy `NOT NULL`. That was acceptable only because those rows were local test data. In production you would add the column nullable, backfill it, then add the constraint.
- **Behavior in the database is easy to miss.** The triggers carry a comment, and `docs/architecture.md` and these docs describe them. Anyone who reads only the TypeScript would never learn that every write sends a notification.

## Testing the data layer

Code whose correctness lives in SQL, such as the guarded writes and the trigger, is tested against **PGlite**, which is Postgres compiled to WebAssembly, with the real migrations applied (_walking-skeleton D13_). Mocking the query builder would test nothing, because the guard _is_ the SQL. The auth spike showed that PGlite even catches the concurrency bugs that matter here: a deliberately racy read-then-write token spend failed the concurrency tests on both PGlite and real Postgres, because statements interleave at every `await`.
