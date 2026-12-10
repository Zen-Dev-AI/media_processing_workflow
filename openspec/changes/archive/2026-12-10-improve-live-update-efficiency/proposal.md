# Proposal

## Why

Live job updates (`add-live-job-updates`) cost more than the polling they replaced once transcodes run. Each step's progress write (every 2 s per running step, several steps at once) becomes one notification. The API writes each notification to every open stream separately. Every open jobs list then refetches the whole list, although the list shows no step or progress fields. At the ~100 open streams the k6 tests will use, a single job with 3 steps transcoding causes about 150 stream writes a second and up to 4 full list reads a second per open list page. Fixing it now keeps the load test measuring the app rather than this waste.

## What Changes

- **The API batches change events:** a stream receives the changes of a short window (250 ms) in one write, with each job named once, instead of one write per database notification. `resync` still goes out at once.
- **Events say what changed:** a `job-changed` event's data gains `parts`: `"job"` when the job row changed (status, review, error and the other fields the jobs list shows), `"steps"` when one of its steps changed (status or progress). The database trigger sends which table changed.
- **The jobs list ignores step-only changes:** the jobs page refetches its list only for events whose `parts` include `"job"`. A job page still refetches its job for either part, so step progress stays live.
- **BREAKING (internal):** the `job-changed` data and the notification payload change shape. The web app and the API ship together, so there is no compatibility period.

Out of scope:

- Sending job data in events (clients still refetch through the jobs endpoints).
- Paging or limiting `GET /jobs` (the list stays unbounded; this change only stops needless refetches of it).
- Fanning events out across several API instances; each instance still listens on its own connection.
- Throttling how often the worker writes progress.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `job-updates`: "Job change events" gains the `parts` field; a new "Job change batching" requirement covers the 250 ms windows; "Pages follow job changes" refetches the jobs list only for changes to the job itself.

## Impact

- **Database:** new migration replacing `notify_job_changed()` so the payload names the table (`job:<id>` or `steps:<id>`). The triggers stay.
- **Contracts:** `@repo/contracts/job-events`: `JobChangedEventSchema` and `JobEvent` gain `parts`.
- **API:** `PostgresJobChangeFeed` parses the new payload; `JobEventStreams` batches feed events once, shared by every stream.
- **Web:** `job-events.ts` passes `parts` on; the job invalidator refetches the list only for `"job"` changes.
- **Tests and docs:** unit tests for the trigger, feed, batching and invalidator; the existing e2e suite; `docs/architecture.md` (Live Job Updates) and `docs/testing.md` where they describe events.
