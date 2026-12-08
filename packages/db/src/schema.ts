import type { JobStatus, MediaMetadata } from '@repo/contracts';
import {
  bigint,
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const todos = pgTable('todos', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: varchar('title', { length: 200 }).notNull(),
  description: text('description'),
  completed: boolean('completed').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export type TodoRecord = typeof todos.$inferSelect;
export type NewTodoRecord = typeof todos.$inferInsert;

// A processing job. `id` is also the Temporal workflow ID. Postgres is the
// source of truth for status; the worker's activities update it with guarded
// writes (see openspec/changes/add-jobs-walking-skeleton/design.md, D3/D4/D10).
// Every job is created from a finished upload and records its source file;
// `media_metadata` is set when processing succeeds
// (see openspec/changes/add-media-upload-ingestion/design.md, D11).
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
  },
  (table) => [index('jobs_created_at_idx').on(table.createdAt.desc())],
);

export type JobRecord = typeof jobs.$inferSelect;
export type NewJobRecord = typeof jobs.$inferInsert;
