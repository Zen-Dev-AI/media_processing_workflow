DROP INDEX "jobs_created_at_idx";--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "reconciled_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "jobs_created_at_id_idx" ON "jobs" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "jobs_reconcile_due_idx" ON "jobs" USING btree (greatest(updated_at, reconciled_at)) WHERE status in ('queued', 'running', 'awaiting_review');--> statement-breakpoint
-- The reconciler records when it last found an open job's run still going
-- (harden-for-growth D1). That write must not reach clients: a change to
-- `reconciled_at` alone sends no notification. Every other change is
-- announced as before (payloads from 0006).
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
