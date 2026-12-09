-- Announce every committed change to a job or one of its steps
-- (add-live-job-updates design D2). The API listens on 'job_changed' and
-- streams the job id to the web app, which refetches the job.
--
-- A trigger rather than a NOTIFY in the code: jobs and steps are written in
-- many places in two apps (API job creation, worker activities, reviews,
-- reconcile), and a trigger cannot be skipped. Postgres delivers
-- notifications only on commit and drops identical payloads within one
-- transaction, so a transaction touching a job and its steps sends one.
-- Guarded updates that match no row fire nothing.
CREATE FUNCTION notify_job_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'job_steps' THEN
    PERFORM pg_notify('job_changed', NEW.job_id::text);
  ELSE
    PERFORM pg_notify('job_changed', NEW.id::text);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER jobs_notify_job_changed
AFTER INSERT OR UPDATE ON jobs
FOR EACH ROW EXECUTE FUNCTION notify_job_changed();
--> statement-breakpoint
CREATE TRIGGER job_steps_notify_job_changed
AFTER INSERT OR UPDATE ON job_steps
FOR EACH ROW EXECUTE FUNCTION notify_job_changed();
