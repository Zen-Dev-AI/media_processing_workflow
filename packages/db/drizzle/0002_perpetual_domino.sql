-- Walking-skeleton jobs have no source file and cannot satisfy the new NOT NULL
-- columns. They are local placeholder data only, so they are removed
-- (see openspec/changes/add-media-upload-ingestion/design.md, D11).
DELETE FROM "jobs";--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "source_key" text NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "source_filename" text NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "source_size_bytes" bigint NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "source_content_type" text NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "media_metadata" jsonb;