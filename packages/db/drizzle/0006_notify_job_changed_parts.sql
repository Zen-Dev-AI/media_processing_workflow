-- Say which table changed (improve-live-update-efficiency design D1): the
-- payload is 'job:<job id>' for jobs and 'steps:<job id>' for job_steps.
-- Steps record progress every few seconds while transcoding, and the jobs
-- list shows no step fields, so the web app refetches the list only for
-- 'job' changes. The triggers from 0005 stay; only the function changes.
--
-- A transaction that touches a job and its steps now sends two
-- notifications (Postgres only drops identical payloads); the API merges
-- them into one event per job per 250 ms window.
CREATE OR REPLACE FUNCTION notify_job_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'job_steps' THEN
    PERFORM pg_notify('job_changed', 'steps:' || NEW.job_id::text);
  ELSE
    PERFORM pg_notify('job_changed', 'job:' || NEW.id::text);
  END IF;
  RETURN NULL;
END;
$$;
