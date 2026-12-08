/** Key prefix the API signs uploads under; only these create upload events. */
export const UPLOADS_PREFIX = 'uploads/';

/** Key prefix the worker stores job files under in the long-term bucket. */
export const JOBS_PREFIX = 'jobs/';

/**
 * Keys of every job output (`jobs/<id>/outputs/...`), as an IAM resource
 * pattern. Sources (`jobs/<id>/source`) do not match, so a role given only
 * this pattern cannot read them (add-processing-pipeline design D2, D7).
 */
export const JOB_OUTPUTS_PATTERN = `${JOBS_PREFIX}*/outputs/*`;
