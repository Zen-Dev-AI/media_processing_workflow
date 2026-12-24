# `@repo/db`

The database schema, its migrations and the client. The API and worker share it. Their queries stay in the code that uses them.

## Files

| File                            | What it does                                                     |
| ------------------------------- | ---------------------------------------------------------------- |
| `src/schema.ts`                 | `users`, `refresh_tokens`, `jobs`, `job_steps`                   |
| `src/client.ts`                 | The connection pool, and a separate connection for notifications |
| `src/migrate.ts`                | Applies the migrations in `drizzle/`                             |
| `src/testing.ts`                | A real in-memory Postgres (PGlite) with those migrations         |
| `src/dependency-unavailable.ts` | Tells "can't reach Postgres" from "Postgres said no"             |
| `src/database-url.ts`           | Builds the URL from the separate fields staging provides         |
| `drizzle/`                      | SQL migrations. Generated, except the triggers, written by hand  |

## Data flow

```text
write to jobs or job_steps --> commit --> trigger --> NOTIFY job_changed
                                                        --> every API instance
```

## Key code

### One row per step

From `src/schema.ts`:

```ts
export const jobSteps = pgTable(
  'job_steps',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 20 }).$type<StepName>().notNull(),
    status: varchar('status', { length: 20 })
      .$type<StepStatus>()
      .notNull()
      .default('pending'),
    /** Temporal's attempt number; 0 until the step first runs. */
    attempt: integer('attempt').notNull().default(0),
    /** 0-100 while a transcode step runs; null for other steps. */
    progress: smallint('progress'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.jobId, table.name] })],
);
```

Four transcodes report progress at once. Separate rows mean none of them overwrites another, as a shared JSON column would. The primary key also makes creating the rows safe to repeat.

### Announcing every change

From `drizzle/0007_harden_for_growth.sql`:

```sql
CREATE OR REPLACE FUNCTION notify_job_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'job_steps' THEN
    PERFORM pg_notify('job_changed', 'steps:' || NEW.job_id::text);
  ELSIF TG_OP = 'UPDATE'
    AND to_jsonb(OLD) - 'reconciled_at' = to_jsonb(NEW) - 'reconciled_at' THEN
    RETURN NULL;
  ELSE
    PERFORM pg_notify('job_changed', 'job:' || NEW.id::text);
  END IF;
  RETURN NULL;
END;
$$;
```

A trigger can't be forgotten the way a call in the code can. The payload says which table changed, so a list page can ignore step progress. The middle branch skips the reconciler's bookkeeping.

### An index for open jobs

From `src/schema.ts`:

```ts
index('jobs_reconcile_due_idx')
  .on(sql`greatest(updated_at, reconciled_at)`)
  .where(sql`status in ('queued', 'running', 'awaiting_review')`),
```

The reconciler only looks at open jobs, so the index holds only those. It stays small however many finished jobs pile up.

## Not obvious from the code

- **Status columns have no `CHECK` constraint.** TypeScript is the only thing stopping an invalid value.
- **Allowed status changes aren't in the schema.** They're the `WHERE` clauses in [`activities/`](../../apps/worker/src/activities/README.md) and [`steps/`](../../apps/worker/src/steps/README.md).
- **Postgres sends notifications on commit only**, and merges identical ones within a transaction.
- **The API never migrates on startup.** Several instances would race. A separate command does it.
- **Later migrations replace earlier ones.** `notify_job_changed()` first appears in `0005`; the version in use is in `0007`.
- **PGlite tests need no Docker**, and they cover the guards and triggers that a mocked database would hide.

## Try it

In `drizzle/0007_harden_for_growth.sql`, replace the condition after `AND` with `false`. What would browsers do every 2 minutes? Then run:

```bash
pnpm --filter @repo/api exec vitest run job-change-trigger
```

<details><summary>What happens</summary>

One test fails, "sends nothing when only the reconcile check time changes". Every reconcile pass would make open pages refetch jobs that didn't change.

Undo this with git. Never edit a migration that a real database has already applied: write a new one.

</details>

## Related

- The idea: [Data model](../../concepts/03-data-model.md)
