# 10. Failure modes

"What happens when X fails?" is the most common follow-up question in a design interview, and the one that most separates a sketch from a system. This doc gathers every known failure in one place: what breaks, what retries, how the job ends, what the user sees, and what recovers it. Each row points to the doc that explains the mechanism.

## How to read a failure

For any failure, ask five questions:

1. **Detection.** How does the system notice? (an exception, a timeout, a missing heartbeat, a stale row)
2. **Containment.** What else stops working? (ideally nothing: one job, one step)
3. **Retry.** Is it transient? Who retries, how often, and for how long?
4. **Outcome.** If retries run out, what state does the data end in? Is it final and readable?
5. **Recovery.** Does anything heal it automatically? If not, what does an operator do?

## Infrastructure outages

| What is down                 | Detection                                                  | What keeps working                                               | What waits or retries                                                                                                                                                     | Recovery                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Postgres**                 | Query errors; `/health/ready` fails; requests get `503`    | Uploads to S3; events queue in SQS; running steps finish         | Status activities, step successes included, retry forever (max 30 s apart). The next step waits for them. Event handling fails, so SQS redelivers, then the DLQ after 10. | Automatic for status. DLQ events need a redrive ([Ingestion](04-upload-and-ingestion.md#dead-letters-set-aside-not-lost)). |
| **Temporal**                 | Start or Update call fails within its deadline             | API reads; uploads; SSE                                          | Starts retry through SQS (5 deliveries, ~2.5 min). Workers reconnect.                                                                                                     | Jobs not started in time end `failed` ("Could not start processing"). Reviews get `503`.                                   |
| **Worker (all)**             | Nothing fails: tasks wait in queues                        | Everything except processing                                     | Workflow and activity tasks wait for a poller. An in-flight transcode is retried after the 60 s heartbeat timeout.                                                        | Automatic when a worker starts. Steps show attempt 2.                                                                      |
| **API (all)**                | `/health` fails, which the load balancer checks on staging | Uploads already signed still land in S3; workers keep processing | Events wait in SQS (visibility, then redelivery)                                                                                                                          | Automatic when the API is back. Browsers fall back to polling and reconnect.                                               |
| **S3**                       | SDK errors                                                 | Reads of jobs; review of finished jobs                           | promote, probe and transcode attempts retry with backoff                                                                                                                  | Steps fail after their attempts; the job fails with the step's message.                                                    |
| **SQS**                      | Long poll errors                                           | Everything already in flight                                     | The consumer's poll loop retries                                                                                                                                          | S3 cannot deliver events while SQS is down. That is an AWS-level outage.                                                   |
| **Transcribe or its events** | Start fails, or no event within 10 minutes                 | Every other step; review                                         | Start retries 3 times. A lost event is found by the 10-minute check.                                                                                                      | `captions` fails (after an hour at most) and the job still goes to review.                                                 |
| **`LISTEN` connection**      | postgres.js reconnect                                      | All reads and writes                                             | Reconnect; `resync` to every stream                                                                                                                                       | Automatic. Clients refetch.                                                                                                |
| **ffmpeg missing**           | Startup check runs `-version`                              | —                                                                | The worker refuses to start                                                                                                                                               | Install FFmpeg or set `FFMPEG_PATH`. A job that hits it anyway fails non-retryably.                                        |

The pattern to notice: **queues and durable state between components mean that an outage delays work instead of losing it.** SQS holds events while the API is down. Temporal holds tasks while workers are down. Status activities hold their writes while Postgres is down.

## Processing failures

| Situation                                               | What is retried                                                        | Job ends as                                                                          | What the user sees                                    |
| ------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Upload missing at promote                               | Nothing (`SourceMissing`)                                              | `failed`: `promote: Uploaded file is no longer available`                            | `promote` failed; every later step skipped            |
| File is not media                                       | Nothing (`UnsupportedMedia`)                                           | `failed`: `probe: Unsupported media: no audio or video stream found`                 | `probe` failed; later steps skipped                   |
| Corrupt stream breaks one output                        | 3 attempts with backoff; each attempt's error recorded                 | `failed`: `<step>: Transcoding failed` (thumbnail: `Could not create the thumbnail`) | That step failed; the other outputs finished and play |
| ffmpeg missing on one worker                            | Nothing (non-retryable)                                                | `failed`: `thumbnail: Media tools are not available on the worker`                   | An error on each ffmpeg step                          |
| Worker crashes mid-transcode                            | After the 60 s heartbeat timeout, a fresh attempt in a new temp folder | Unaffected                                                                           | Attempt 2 on the step                                 |
| Output upload to S3 fails                               | The attempt fails and is retried                                       | Unaffected unless every attempt fails                                                | The attempt count rises                               |
| More transcodes than the concurrency limit              | They wait on the transcode queue                                       | Unaffected                                                                           | Steps stay `pending` until they start                 |
| A bug throws outside any step                           | Workflow task retries (Temporal); the catch-all calls `markFailed`     | `failed` with the error's first line                                                 | The job's error message                               |
| Run terminated, reset or timed out from the Temporal UI | Nothing                                                                | Reconciler: `failed`, "Processing ended unexpectedly", within ~4 min                 | Job and its running steps end as failed               |

Design rules behind this table ([Workflow orchestration](05-workflow-orchestration.md)):

- **Permanent errors fail fast.** Retrying a file that is not media only delays the message.
- **Partial failure is visible and contained.** One broken rendition does not hide the others.
- **The message is about the domain, not the code.** `preview: Transcoding failed`, never a stack trace.

## Ingestion failures

| Situation                                        | Retried?                   | Outcome                                                         |
| ------------------------------------------------ | -------------------------- | --------------------------------------------------------------- |
| Upload request invalid                           | No                         | `400`; the form shows the message                               |
| Storage rejects the upload (type, size, expired) | No                         | "Upload failed"; no job                                         |
| Duplicate upload event                           | n/a                        | No effect (idempotent)                                          |
| Temporal unreachable when the event arrives      | Yes, 5 deliveries          | `failed`: "Could not start processing"                          |
| Postgres unreachable when the event arrives      | Yes, then the DLQ after 10 | No job until redrive                                            |
| Upload expired before the event is handled       | No                         | No job                                                          |
| Event never delivered (theoretical)              | —                          | No job. The upload expires after a day; the user uploads again. |

## Review failures

| Situation                                  | Response                                      | State afterwards                                                                  |
| ------------------------------------------ | --------------------------------------------- | --------------------------------------------------------------------------------- |
| Review while outputs are still being made  | `409` (validator: `NotAwaitingReview`)        | Unchanged                                                                         |
| A second decision                          | `409`                                         | The first decision stands                                                         |
| Reject without a note                      | `400` (Zod, then the validator as a backstop) | Unchanged                                                                         |
| The run already completed                  | `409` (`WorkflowNotFound`)                    | Unchanged                                                                         |
| Temporal unreachable                       | `503 Could not record the review, try again`  | Still `awaiting_review`                                                           |
| Temporal slow, or Postgres down, past 10 s | `503`, then `409` on retry                    | Decision may be recorded; job ends `succeeded` or `rejected` once the write lands |

## Client-side failures

| Situation                                | What happens                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------- |
| Access token expires                     | `401`, single-flight refresh, request retried once                           |
| Refresh token expired, revoked or reused | Session cleared; sign-in page, then back to the original page                |
| Event stream drops                       | Polling every 2 s; reconnect with backoff and jitter; refetch on open        |
| Signed link expired (page open > 1 h)    | The image or player fails; reloading signs new links                         |
| Two tabs refresh at the same instant     | The second refresh counts as token reuse; both tabs go to sign in (accepted) |

## Known gaps, stated honestly

A good design names its weak spots and the cost of closing them:

| Gap                                                                  | Impact                                                        | Fix, if needed                                                                                                                      |
| -------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| A start that times out but succeeded, followed by exhausted attempts | Job `failed` for a start that worked; its run stops at once   | Transactional outbox, or let the workflow create the job row                                                                        |
| Changing the workflow while runs are in flight                       | Replay can fail for old runs                                  | Mostly closed: new commands go behind `patched()`, with a replay test. Worker deployment versions would remove the need to remember |
| Rate-limit counters are per instance                                 | The effective limit multiplies with instances                 | Redis-backed throttler, or WAF at the edge                                                                                          |
| Signed links last an hour                                            | Long viewing sessions break                                   | CloudFront signed cookies                                                                                                           |
| One worker process polls both queues                                 | A CPU-bound transcode competes with status writes on one host | Separate deployments per queue                                                                                                      |
| `status` columns have no `CHECK` constraint                          | Only TypeScript stops an invalid status                       | Add `CHECK` constraints                                                                                                             |
| No authorization                                                     | Every user sees every job                                     | Ownership column, filtered queries, per-user SSE filter                                                                             |
| A review `503` after the 10 s wait can hide a recorded decision      | The user retries and gets `409`                               | Answer `202` or "may already be recorded" when the deadline, not the connection, failed                                             |
| The DLQ has no alarm                                                 | Someone has to look at the page                               | A CloudWatch alarm on `ApproximateNumberOfMessagesVisible > 0`                                                                      |

## Planned: failure-scenario tests

Most failures above are covered by unit tests (guarded writes on PGlite, workflow tests with failing activity mocks on the time-skipping server) and a few e2e tests (non-media upload, duplicate event, review conflicts). A planned addition is an e2e suite that **recreates real production failures against the running system**, each with a write-up here explaining what it teaches:

| Scenario                                        | How to inject it                                      | What it should prove                                             |
| ----------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------- |
| Database outage mid-job                         | Stop Postgres during a transcode, then start it       | Status catches up; no step runs twice; the job finishes          |
| Worker crash mid-transcode                      | Kill the worker process during `hls_720p`             | Attempt 2 starts after the heartbeat timeout; output is complete |
| Temporal down at upload                         | Stop Temporal, upload, then start it within 2 min     | The job starts on a later delivery                               |
| Temporal down for longer than the start retries | Stop Temporal for more than 3 min                     | The job ends `failed`, "Could not start processing"              |
| Events dead-lettered                            | Stop Postgres for more than 10 deliveries             | Events reach the DLQ; redrive creates exactly the missing jobs   |
| Run terminated from outside                     | Terminate a run through the Temporal client           | The reconciler fails the job within two intervals                |
| Listener disconnect                             | Kill the `LISTEN` backend with `pg_terminate_backend` | Clients receive `resync` and show current data                   |

This is chaos engineering at a small scale. The value is not only finding bugs: each test turns a paragraph in these docs into something that is checked on every run.

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>Postgres is down for ten minutes in the middle of a transcode. What happens to the job?</strong></summary>

The transcode finishes and uploads its file. Recording the success then retries, up to 30 seconds apart, until Postgres is back. Nothing runs twice, and the page catches up. It may show an old status meanwhile.

</details>

<details>
<summary><strong>How would you notice a stuck ffmpeg, as opposed to a dead worker?</strong></summary>

Heartbeat only when bytes or frames move. A timer would keep beating while ffmpeg hangs, and the hang would last until the hour-long timeout.

</details>

<details>
<summary><strong>Which failure here needs a person?</strong></summary>

Events in the dead-letter queue: someone has to redrive them. There is no alarm yet, so someone also has to look. Everything else recovers by itself or ends in a readable failure.

</details>
