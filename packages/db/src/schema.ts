import type { JobStatus, MediaMetadata } from '@repo/contracts';
import {
  bigint,
  boolean,
  index,
  jsonb,
  pgTable,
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
