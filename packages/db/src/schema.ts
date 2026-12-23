import type {
  JobStatus,
  MediaMetadata,
  ReviewDecision,
  StepName,
  StepStatus,
} from '@repo/contracts';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

// A user account (openspec/changes/add-authentication/design.md, D7). The
// email is stored normalized (trimmed, NFC, lower-case) by the API, so the
// unique index makes addresses case-insensitively unique.
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex('users_email_idx').on(table.email)],
);

export type UserRecord = typeof users.$inferSelect;
export type NewUserRecord = typeof users.$inferInsert;

// Rotating refresh tokens (D3): one row per issued token, matching the
// package's `RefreshTokenRecord`. `id` is the token's SHA-256, never the token.
// Revoking a family marks every row in it; a family counts as revoked when any
// of its rows is, which also covers tokens saved into it afterwards.
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: text('id').primaryKey(),
    familyId: text('family_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    familyExpiresAt: timestamp('family_expires_at', {
      withTimezone: true,
    }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revoked: boolean('revoked').notNull().default(false),
    claims: jsonb('claims').$type<Record<string, unknown>>(),
  },
  (table) => [
    index('refresh_tokens_family_id_idx').on(table.familyId),
    index('refresh_tokens_user_id_idx').on(table.userId),
    index('refresh_tokens_family_expires_at_idx').on(table.familyExpiresAt),
  ],
);

export type RefreshTokenRow = typeof refreshTokens.$inferSelect;
export type NewRefreshTokenRow = typeof refreshTokens.$inferInsert;

// A processing job. `id` is also the Temporal workflow ID. Postgres is the
// source of truth for status; the worker's activities update it with guarded
// writes (see openspec/changes/add-jobs-walking-skeleton/design.md, D3/D4/D10).
// Every job is created from a finished upload and records its source file;
// `media_metadata` is set when `probe` finishes
// (see openspec/changes/add-processing-pipeline/design.md, D4). The review
// columns hold the QC decision (same design, D2 and D13).
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    status: varchar('status', { length: 20 })
      .$type<JobStatus>()
      .notNull()
      .default('queued'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    /** Key of the source file in the long-term `media` bucket. */
    sourceKey: text('source_key').notNull(),
    sourceFilename: text('source_filename').notNull(),
    // Uploads are capped at 500 MiB, far below Number.MAX_SAFE_INTEGER.
    sourceSizeBytes: bigint('source_size_bytes', { mode: 'number' }).notNull(),
    sourceContentType: text('source_content_type').notNull(),
    mediaMetadata: jsonb('media_metadata').$type<MediaMetadata>(),
    /** Language tag of the captions, e.g. `en-US`; null without captions. */
    captionsLanguage: varchar('captions_language', { length: 35 }),
    reviewDecision: varchar('review_decision', {
      length: 10,
    }).$type<ReviewDecision>(),
    reviewNote: text('review_note'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    /**
     * When the reconciler last found this open job's run still going
     * (harden-for-growth D1). Changing only this column notifies no one.
     */
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
  },
  (table) => [
    // The jobs list pages newest first by (created_at, id), read backward
    // (harden-for-growth D2).
    index('jobs_created_at_id_idx').on(table.createdAt, table.id),
    // The reconciler's queue: open jobs by when they were last seen alive
    // (harden-for-growth D1). The predicate is a literal so a query with the
    // same literal can use this partial index.
    index('jobs_reconcile_due_idx')
      .on(sql`greatest(updated_at, reconciled_at)`)
      .where(sql`status in ('queued', 'running', 'awaiting_review')`),
  ],
);

export type JobRecord = typeof jobs.$inferSelect;
export type NewJobRecord = typeof jobs.$inferInsert;

// One processing step of a job, one row per step name
// (openspec/changes/add-processing-pipeline/design.md, D2 and D3). Rows are
// created `pending` when the job starts running; step activities and the
// workflow update them with guarded writes.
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

export type JobStepRecord = typeof jobSteps.$inferSelect;
export type NewJobStepRecord = typeof jobSteps.$inferInsert;
