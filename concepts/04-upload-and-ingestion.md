# 4. Upload and ingestion

How does a 500 MB file become a job without the API ever touching its bytes, and without ever creating two jobs for one upload? This doc covers direct-to-storage uploads, event-driven job creation, at-least-once delivery, and what happens to events that keep failing.

## The naive design and why it fails

The first design most people sketch:

```text
browser --(multipart file)--> API --(PutObject)--> S3
                               |
                               +--> INSERT job; start workflow; return 201
```

Its problems at scale:

1. **Every byte passes through the API.** A 500 MB upload ties up a connection, memory or disk, and bandwidth on an instance whose real job is answering small requests. Ten concurrent uploads can starve every other user.
2. **The request is as long as the upload.** Load balancers, proxies and mobile networks time out long requests.
3. **Three side effects in one request** (store, insert, start). If the process dies between them, you get a file with no job, or a job with no run. There is no retry, because the client already got an error, or worse, a success.

The fix is to split the work into hops, each a producer and a consumer joined by something durable.

## The design: a signed upload, then an event

```text
 PRODUCER                    DURABLE HAND-OFF                 CONSUMER
 browser                     (one short HTTP call)            API  POST /uploads
   reserve a job id, get a signed POST policy for uploads/<jobId>

 browser --signed POST-->    S3 ingest bucket                 (storage enforces the policy)

 S3 ingest bucket            SQS upload event queue           API  IngestionConsumer
   s3:ObjectCreated:*          (redrive to DLQ after 10)        HEAD, insert job, start run

 API                         Temporal task queue              worker  processJob
```

### Step 1: `POST /uploads` signs a narrow permission

The API validates the request against `CreateUploadRequestSchema` (filename 1–255 characters, `audio/*` or `video/*`, 1 byte to 500 MiB), reserves a job ID and signs an S3 POST policy for that one key. The policy also fixes the content type and the filename, and caps the size at what the client declared ([`uploads/`](../apps/api/src/uploads/README.md)).

What the policy guarantees, enforced by S3 rather than by our code:

| Attempt                                | S3's answer                            |
| -------------------------------------- | -------------------------------------- |
| Valid upload                           | `204`, stored at `uploads/<jobId>`     |
| Different `Content-Type` than declared | `403 AccessDenied`                     |
| Larger than the declared size          | `400 EntityTooLarge`                   |
| After 15 minutes                       | `403 AccessDenied`                     |
| `key` field changed to another job ID  | `403 AccessDenied` (the key is signed) |

These results came from the ingestion spike, recorded in _ingestion D15_.

**Why a POST policy and not a presigned PUT?** A presigned PUT URL cannot limit the upload size. Anyone holding it could send 5 GB. The POST policy's `content-length-range` makes the declared size a hard limit, and capping it at the _declared_ size rather than the global maximum means a client cannot declare 1 KB and send 500 MB (_ingestion D5_).

**Why nothing is written yet:** the job does not exist until the file does. An abandoned upload leaves no row, no run and, after a day, no object.

**A subtle point: signing is acting.** The API's IAM role needs `s3:PutObject` on `uploads/*` even though the browser does the upload. A signature is only valid while the signer could perform the action itself. The same rule explains why the API needs `s3:GetObject` on outputs to sign playback links ([Security](09-security.md#least-privilege-iam-per-app)).

### Step 2: the browser uploads straight to S3

The web app posts a `FormData` with the signed fields first and the file last (S3 requires that order) using plain `fetch`, not the API client, because the URL is S3's and must not get the API's bearer token or JSON headers. The ingest bucket's CORS rule allows `POST` only from the stage's web origin.

### Step 3: S3 announces the upload on SQS

The ingest bucket sends `s3:ObjectCreated:*` for keys under `uploads/` to the upload event queue. The queue policy lets only `s3.amazonaws.com` send, and only for this bucket's ARN. The queue has a 30-second visibility timeout and moves a message to the dead-letter queue after 10 receives (`infra/lib/constructs/upload-ingestion.ts`).

### Step 4: the API consumes events and creates jobs

`SqsUploadEventSource` long-polls the queue (`WaitTimeSeconds=20`, up to 10 messages, with `ApproximateReceiveCount`) and hands each message body to `IngestionService.handleMessage`. The handler returns `done` (delete the message) or `retry` (leave it; SQS delivers it again after the visibility timeout).

The core of the design is what the handler does with one event. Every step is safe to repeat:

1. **Is it ours?** Only objects at `uploads/<jobId>` in the ingest bucket become jobs. Anything else is dropped.
2. **Is the upload still there?** A HEAD request finds out. It may have expired, or its job may have moved it already.
3. **Record the job once.** The insert does nothing if the job exists.
4. **Has the job already ended?** A job that failed after its start attempts ran out stays failed.
5. **Start the run.** The workflow ID is the job ID, and Temporal refuses a second run with the same ID, so "already started" counts as success. If Temporal can't be reached, the message stays on the queue; on the fifth delivery the job is marked `failed` instead.

The code is in [`ingestion/`](../apps/api/src/ingestion/README.md).

## At-least-once delivery, made safe

SQS standard queues deliver every message **at least once**: occasionally twice, and in any order. A consumer can also crash after doing its work but before deleting the message. The design does not try to prevent duplicates. Instead it makes them harmless. Walk through each duplicate:

| Duplicate arrives when…                            | What happens                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| The job row exists, the run is in progress         | Insert does nothing; start throws `WorkflowExecutionAlreadyStarted`, which is success; message deleted.  |
| The run has completed                              | Same: `REJECT_DUPLICATE` refuses a new run with that ID.                                                 |
| The job already failed to start (final)            | Step 4 sees a final status and stops.                                                                    |
| The upload was already promoted (moved to `media`) | HEAD finds nothing; the event is dropped.                                                                |
| Two consumers handle the same message concurrently | Both inserts target one primary key; both starts target one workflow ID. One wins, the other is a no-op. |

So the system gets **effectively-once** job creation from at-least-once delivery plus two natural idempotency keys: the job's primary key and the workflow ID. No deduplication table, no distributed lock and no FIFO queue are needed.

> **Interview angle.** "Exactly-once delivery" is not something a distributed system can promise. What you can build is at-least-once delivery plus idempotent processing, which gives exactly-once _effects_. Here the idempotency key is not invented: it is the job ID, already embedded in the object key by the upload permission.

## Retries go through the queue

What if Temporal is down when the event arrives? The consumer returns `retry` and leaves the message on the queue. SQS makes it visible again after 30 seconds. After `INGESTION_MAX_START_ATTEMPTS` (5) deliveries, about 2.5 minutes, the consumer gives up: it marks the job `failed` with "Could not start processing" (a guarded `queued → failed` update) and deletes the message.

Why use the queue for retries instead of retrying in a loop in process?

- The retry survives an API restart: the message is still in SQS.
- The consumer is never blocked by one bad message. It moves on, and the message comes back later.
- `ApproximateReceiveCount` gives a free, durable attempt counter.

Two smaller decisions here:

- **A 5-second start deadline.** Without it, the Temporal client's own gRPC retries (10 attempts with backoff) held each start about 21 seconds while Temporal was down, blocking the consumer. A deadline makes a failed start cheap and leaves the retrying to SQS (_walking-skeleton D9_).
- **A fixed 30-second backoff** instead of exponential backoff with `ChangeMessageVisibility`. It gives about 2.5 minutes of retries, enough to cover a Temporal restart, with less code. Exponential backoff is the upgrade if outages last longer (_ingestion D7_).

## Dead letters: set aside, not lost

The 5-attempt rule handles "Temporal is down". The dead-letter queue catches the other case, where handling **crashes** before it can even decide. For example, if Postgres is down the job cannot be inserted or marked failed. After 10 receives, SQS moves the message to the DLQ, which keeps it for 14 days.

A DLQ that nobody looks at is a data-loss bug with a delay, so the API exposes it (`apps/api/src/set-aside-events/`):

```text
 GET /ingestion/set-aside-events
   GetQueueAttributes                      -> approximate count
   ReceiveMessage, VisibilityTimeout=0     -> peek up to 10, never delete
   ListMessageMoveTasks                    -> latest redrive status

 POST /ingestion/set-aside-events/redrive
   StartMessageMoveTask DLQ -> upload queue (both named)   -> 202, or 409 while one runs
```

Design points (_pipeline D11_):

- **Looking without taking.** Receiving with a zero visibility timeout leaves the message visible, so listing changes nothing. One receive can return the same message several times, so the listing de-duplicates by message ID. Each look raises the receive count, which the page shows in its "Receives" column (the count includes these views).
- **Use SQS's own redrive.** `StartMessageMoveTask` (available since 2023) moves messages at SQS's pace and reports progress. A hand-written loop (receive from the DLQ, send to the queue, delete) has its own duplicate and loss windows.
- **Name both queues.** Without an explicit destination, SQS returns each message to the queue it came from, and fails with `CouldNotDetermineMessageSource` for messages put on the DLQ directly. The spike found this.
- **Redrive is safe because the consumer is idempotent.** After an outage, redriving everything creates the missing jobs and changes nothing for jobs that already exist.
- **Counts are approximate.** `ApproximateNumberOfMessages` lags a few seconds. A move started just after an event arrived can finish with 0 moved, so the page offers the action again while events remain.

## Why the consumer lives in the API

The upload consumer could live in the worker, in its own app, or even in a Temporal workflow. It lives in the API (_ingestion D6_):

- **Worker:** it would need a Temporal client and its own copy of job creation, breaking the rule that the worker is only a Temporal worker.
- **A separate `apps/ingestor`:** the cleanest separation, but a fourth process for development and e2e. Because the consumer sits behind the `UploadEventSource` interface, moving it later is a small refactor.
- **A polling workflow:** SQS I/O belongs in activities, and a workflow that polls would just rebuild SQS long polling inside Temporal while filling its history.

The tradeoff accepted: ingestion throughput is tied to the API process, and messages are handled one at a time. That is fine at this scale. Under load, the first steps are to handle a batch of 10 concurrently and then to split out the consumer ([Scaling](11-scaling-and-evolution.md)).

## Shutdown without losing work

Nest runs every `onModuleDestroy` hook before any `onApplicationShutdown` hook. The consumer stops in `onModuleDestroy`: it aborts the long poll and finishes the message in progress. The Postgres, Temporal and AWS clients close in `onApplicationShutdown`. A message being handled during a deploy therefore never loses its connections halfway. If the process is killed anyway, the message was not deleted, so SQS redelivers it and the idempotent handler finishes the job.

## Failure catalog for this hop

| Failure                                     | Retried?                                  | Outcome                                    |
| ------------------------------------------- | ----------------------------------------- | ------------------------------------------ |
| Invalid upload request                      | No                                        | `400`; no job                              |
| S3 rejects the upload (type, size, expired) | No                                        | The form shows "Upload failed"; no job     |
| Duplicate event                             | n/a                                       | No effect                                  |
| Temporal unreachable                        | Yes, through SQS, 5 deliveries (~2.5 min) | Job `failed`: "Could not start processing" |
| Postgres unreachable                        | Yes, through SQS, then the DLQ            | No job until the event is redriven         |
| Upload expired before the event is handled  | No                                        | Event dropped; no job                      |
| An object outside `uploads/<uuid>`          | No                                        | Logged and dropped                         |
| The API is down                             | Events wait in SQS                        | Jobs appear once it is back                |

Known gap: if the start call times out but Temporal _did_ start the run, and the attempts then run out, the API marks the job `failed` while a run exists. The run's first activity, `markRunning`, finds the job is not `running` and returns its status, so the run fails at once (`Job is failed; processing skipped`) without promoting the upload, transcoding or touching the job (_stop-run-for-ended-job_). The job is still `failed` for a start that in fact succeeded. A transactional outbox would close that window. See [Consistency](06-consistency-and-idempotency.md#the-dual-write-problem).

## Check yourself

Answer out loud first, then open the answer.

<details>
<summary><strong>Why not upload the file to the API and have it write to S3?</strong></summary>

Every byte would pass through the API process: long requests, memory or disk pressure, and large uploads starving small requests. A signed POST lets S3 take the bytes and **enforce the limits itself** (type, size, key, expiry).

</details>

<details>
<summary><strong>Why a presigned POST rather than a presigned PUT?</strong></summary>

A PUT URL cannot limit the size. A POST policy has `content-length-range`, and here it is capped at the size the client declared, so a client cannot declare 1 KB and send 500 MB.

</details>

<details>
<summary><strong>Why create the job from the S3 event instead of having the client call "create job" after the upload?</strong></summary>

The client could crash or lie between the two calls, leaving an upload with no job or a job with no file. The event is produced by storage, so it exists only if the file does. It is delivered durably and retried. The job ID is embedded in the signed key, so the event carries its own idempotency key.

</details>

<details>
<summary><strong>SQS delivers at least once. How do you avoid duplicate jobs and duplicate processing?</strong></summary>

Two natural keys. `INSERT ... ON CONFLICT (id) DO NOTHING` on the job ID parsed from the key, and a workflow ID equal to the job ID with `REJECT_DUPLICATE`, so a second start is "already started", which counts as success. No dedup table, no lock, no FIFO queue. That gives exactly-once _effects_ on top of at-least-once delivery. See [Consistency](06-consistency-and-idempotency.md#idempotency-keys-that-already-exist).

</details>

<details>
<summary><strong>Temporal is down when an upload event arrives. What happens?</strong></summary>

The start fails within its 5-second deadline. The consumer leaves the message, SQS redelivers it after the 30-second visibility timeout, and after 5 deliveries (~2.5 min) the job is marked `failed`, "Could not start processing", with a guarded `queued → failed` update. If Temporal comes back in time, a later delivery starts the run.

</details>

<details>
<summary><strong>What is a dead-letter queue for, and what is the risk of having one?</strong></summary>

It sets aside messages that fail on every delivery (here, after 10), so they stop blocking work but are not lost. The risk is that nobody looks: a DLQ without visibility is delayed data loss. Here, an API page lists set-aside events without consuming them (visibility timeout 0) and redrives them with `StartMessageMoveTask`. That is safe because the consumer is idempotent. In production, add an alarm on its depth.

</details>
