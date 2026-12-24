# 12. Interview questions

Practice questions about this system, grouped by topic. Try to answer each one out loud before opening the answer. A strong answer names the tradeoff, not just the choice. Each answer links to where the full reasoning lives.

## Warm-up: the whiteboard round

<details>
<summary><strong>Design a system where users upload videos, the system makes thumbnails and adaptive streams, and a person approves the result. Walk through it.</strong></summary>

1. **Clarify:** file sizes (up to 500 MB), formats (audio and video), outputs (thumbnail, preview, HLS at 3 qualities), latency expectations (minutes are fine), human review (no deadline), scale (start with 1,000 a day).
2. **Upload:** the client gets a signed POST policy and uploads straight to object storage. The API never sees bytes.
3. **Trigger:** the storage event goes to a queue. A consumer creates the job idempotently and starts a workflow whose ID is the job ID.
4. **Process:** a durable workflow promotes the file, probes it, fans out to transcodes on a separate rate-limited queue, then waits for review.
5. **State:** job and step status in Postgres, written by activities with guarded updates. The UI reads only Postgres.
6. **Deliver:** signed URLs for single files. HLS playlists are served by the API with signed segment links (later, a CDN with signed cookies).
7. **Live UI:** DB triggers `NOTIFY`, the API pushes invalidations over SSE, and clients refetch.
8. **Failures:** retries per activity, non-retryable domain errors, a DLQ with redrive, a reconciler for runs that ended from outside.

See [Architecture overview](02-architecture-overview.md).

</details>

<details>
<summary><strong>Where is the bottleneck, and how do you scale it?</strong></summary>

Transcode CPU, by a wide margin: about 15–20 CPU-minutes per job against milliseconds for everything else. Workers pull from a dedicated transcode queue with a per-worker concurrency cap, so you add workers and autoscale on queue backlog. Next: right-sized or Spot instances, per-chunk parallelism for long videos, or a managed transcoder behind the existing `MediaTranscoder` interface. See [Scaling](11-scaling-and-evolution.md#1-transcode-cpu-first-and-by-far-the-biggest).

</details>

## Uploads and ingestion

<details>
<summary><strong>Why not upload the file to the API and have it write to S3?</strong></summary>

Every byte would pass through the API process: long requests, memory or disk pressure, and large uploads starving small requests. A signed POST lets S3 take the bytes and **enforce the limits itself** (type, size, key, expiry). See [Upload and ingestion](04-upload-and-ingestion.md#the-naive-design-and-why-it-fails).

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

## Orchestration

<details>
<summary><strong>Why Temporal instead of a queue and a state column?</strong></summary>

The pipeline needs per-step retries and timeouts, parallel fan-out and join, waiting days for a human, and crash recovery. With a queue you write all of that yourself, as a state machine spread across handlers. With durable execution you write straight-line async code, and the engine persists progress and replays after crashes. The costs: an operational dependency, the determinism rule, and workflow versioning. See [Workflow orchestration](05-workflow-orchestration.md).

</details>

<details>
<summary><strong>Why must workflow code be deterministic? Give examples of what breaks it.</strong></summary>

After a crash, Temporal replays the workflow code against its recorded history. The code must make the same calls in the same order. `Date.now()`, `Math.random()`, network or database calls, and reading configuration all differ between runs. Changing the code while runs are in flight also breaks replay. Side effects go in activities. Time and randomness come from Temporal's deterministic APIs.

</details>

<details>
<summary><strong>Why Promise.allSettled for the output steps?</strong></summary>

`Promise.all` rejects on the first failure and leaves the other activities running unobserved. The requirement is that one failed output must not stop the others, so every branch runs to the end. Each failure is recorded immediately, and the job's message is the first failure in step order, which is deterministic.

</details>

<details>
<summary><strong>A transcode takes 40 minutes. The worker dies at minute 10. When does the system notice, and what happens?</strong></summary>

With only a 60-minute `startToCloseTimeout`, it would notice at minute 60. The activity heartbeats every second, and `heartbeatTimeout` is 60 seconds, so Temporal fails the attempt about a minute after the crash and retries it on another worker, in a fresh temp folder. The step shows attempt 2.

</details>

<details>
<summary><strong>How do you stop ten uploads from launching forty ffmpeg processes?</strong></summary>

Transcodes run on their own task queue, and each worker polls it with `maxConcurrentActivityTaskExecutions = TRANSCODE_CONCURRENCY` (2). Extra work waits in the queue, which is pull-based backpressure. Cheap work (status writes, probes) is on another queue, so it is not stuck behind transcodes.

</details>

<details>
<summary><strong>Which errors should not be retried, and how do you tell Temporal?</strong></summary>

Errors that retrying cannot fix: the source is missing, the file is not media, or ffmpeg is not installed. Activities convert those domain errors into `ApplicationFailure.create({ nonRetryable: true, type })`. A gotcha: the SDK names a plain `Error` by its class name, so relying on `nonRetryableErrorTypes` with the `name` property silently fails to match.

</details>

<details>
<summary><strong>Why is the review a Workflow Update and not a Signal?</strong></summary>

A Signal is fire-and-forget: the API could not tell the user that the job was not awaiting review, or that the decision was stored, and double clicks would both be "sent". An Update has a validator that can refuse before anything is recorded, and a handler that returns a result. So the HTTP response is the workflow's own answer: 200, 409 or 400, plus 503 when the API's 10-second wait runs out (the decision may still be recorded).

</details>

<details>
<summary><strong>How do you handle a workflow that was terminated by an operator?</strong></summary>

The workflow code never runs again, so its job would stay `running`. A Temporal Schedule runs a reconciler every 2 minutes. It finds open jobs untouched for 2 minutes and describes each run. Terminated, timed-out and cancelled runs make the job `failed`, a failed run's own message is copied to the job, and completed runs take their result. All of it uses guarded writes that only touch open jobs, so a final status is never overwritten.

</details>

## Data and consistency

<details>
<summary><strong>Temporal already knows each run's state. Why store status in Postgres?</strong></summary>

Relational queries for the UI (lists, joins, filters), data that outlives Temporal's history retention, decoupling the UI from the orchestration engine, and a natural place for business data such as reviews and metadata. The price is two systems that can disagree, closed with guarded writes, unlimited retries on status writes and a reconciler.

</details>

<details>
<summary><strong>What is a guarded write, and why is it better than read-then-write?</strong></summary>

A conditional `UPDATE` whose `WHERE` names the allowed previous states: `SET status='failed' WHERE id=$1 AND status IN ('queued','running','awaiting_review')`. It is atomic, so no race between reading and writing. It is idempotent, because a repeat matches nothing. And it is monotonic, because final states can never be left. The set of `WHERE` clauses _is_ the state machine. See [Consistency](06-consistency-and-idempotency.md#guarded-writes-state-machines-in-sql).

</details>

<details>
<summary><strong>Describe a dual-write problem in this system and how you would fix it properly.</strong></summary>

The upload consumer inserts the job in Postgres and then starts a Temporal run. If the start times out but actually succeeded, and the attempts run out, the job is `failed` while a run exists. A **transactional outbox** fixes it: write the job and a "start" record in one transaction, and have a relay start runs until it succeeds. Alternatively, make Temporal the first writer, with the workflow creating the job row in an activity. Until then, limit the damage: here the run's first activity reports the job's status, and a run whose job already ended stops before doing any work.

</details>

<details>
<summary><strong>Why one row per step instead of a JSON array on the job?</strong></summary>

Four transcodes write progress concurrently. A shared JSON document would need read-modify-write and would lose updates. Separate rows mean independent updates, a simple per-row guard, and a natural primary key that makes creating the rows idempotent.

</details>

<details>
<summary><strong>Why is there no outputs table?</strong></summary>

Every output key is derived from the job ID, and an output exists exactly when its step succeeded, because the file is uploaded before the step is marked succeeded. A table would be a second source of truth that could disagree. Derive, don't store.

</details>

<details>
<summary><strong>A late retry of a transcode finishes after the job has already failed. What stops it from marking its step succeeded?</strong></summary>

The shared step guard requires the step to be non-final **and** its job to be non-final (`EXISTS` an open job). The late write matches no row.

</details>

## Real-time updates

<details>
<summary><strong>SSE, WebSockets or polling?</strong></summary>

The flow is one-way, server to browser, so SSE is enough. It is plain HTTP: the same auth, CORS and load balancer, with no upgrade path. WebSockets add two-way complexity that is not needed. Polling was the starting point and remains the fallback when the stream is down.

</details>

<details>
<summary><strong>How do you make sure every write produces an event, even from code you forget about?</strong></summary>

Put it in the database. `AFTER INSERT OR UPDATE` triggers on `jobs` and `job_steps` call `pg_notify`. Notifications are sent only on commit, identical payloads are merged within a transaction, and no-op guarded updates fire nothing. No application code can forget.

</details>

<details>
<summary><strong>Why send "job X changed" instead of the job's data?</strong></summary>

One read path (signed links and access rules stay in the GET endpoints), no stale payloads when events reorder, a tiny contract, and trivial recovery: a missed event is fixed by refetching. The cost is an extra GET per change, kept small by batching.

</details>

<details>
<summary><strong>NOTIFY is not durable. How do you avoid missing updates?</strong></summary>

When the listener reconnects, the API sends `resync` and clients refetch everything they show. When the browser's stream opens or reconnects, including the first time, it refetches everything it shows. Refetches cancel fetches that started before the change. Event IDs with replay were rejected: a refetch already gives the current state.

</details>

<details>
<summary><strong>Progress writes flood the stream. What did you change?</strong></summary>

Two things. The payload says which table changed (`job:` or `steps:`), so the jobs list ignores step-only changes. The API batches once per instance in a **fixed** 250 ms window, merging per job, and writes one string to every stream. A sliding (debounce) window would never flush during steady progress.

</details>

<details>
<summary><strong>How does this work with ten API instances?</strong></summary>

Each instance has one `LISTEN` connection and receives every notification, so any browser can connect to any instance. No sticky sessions, no broker. It stops scaling when the notification rate or the instance count gets large; then you move to Redis, SNS or Kafka with per-subscriber filtering.

</details>

## Delivery and security

<details>
<summary><strong>Why can't you just give the HLS player a signed URL to the master playlist?</strong></summary>

A signature covers one key. The player resolves relative URIs in the playlist against the playlist's URL and drops the query string, so every rendition and segment request is unsigned and gets 403. The API serves the playlists and rewrites each segment line into its own signed link. Bytes still come straight from S3. Long term: CloudFront signed cookies. See [Media delivery](08-media-delivery.md).

</details>

<details>
<summary><strong>Where do you keep tokens in a SPA, and why?</strong></summary>

The access token (15 min) in memory. The refresh token (7 days) in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie scoped to `/auth/token`. It rotates on every use, and reuse revokes the whole sign-in. `localStorage` would let any XSS read a long-lived credential.

</details>

<details>
<summary><strong>The API signs uploads but the browser uploads. Why does the API need s3:PutObject?</strong></summary>

S3 checks the **signer's** permissions when a presigned request is used. Signing counts as acting. The same reason gives the API `s3:GetObject` on outputs, and only on outputs, so it can never sign a link to a source file.

</details>

<details>
<summary><strong>Users upload arbitrary files that you feed to ffmpeg. What are the risks and defenses?</strong></summary>

Parser exploits, local file reads through crafted playlists, resource exhaustion and command injection. Defenses here: `execFile` and `spawn` without a shell, `-protocol_whitelist http,https,tcp,tls`, timeouts and concurrency caps, per-attempt temp folders, filenames kept out of keys and paths, and sanitized error messages. The next layer is sandboxing the transcoder: its own container, no network beyond S3, and a read-only root filesystem.

</details>

## Curveballs

<details>
<summary><strong>Product wants a "cancel job" button. What changes?</strong></summary>

A new final status `cancelled`. A `cancel` Update (or Temporal cancellation) handled by the workflow. Activities must react to cancellation (transcodes already pass `ctx.cancellationSignal` to ffmpeg), steps that are still open become `skipped` or `failed`, and partial outputs need a cleanup activity. Guards gain `cancelled` as a final state. The reconciler maps `CANCELLED` runs to `cancelled` instead of `failed`. The API maps "not cancellable" to 409, like the review gate.

</details>

<details>
<summary><strong>Reviews must time out after 7 days and auto-reject. How?</strong></summary>

`condition(() => result !== undefined, '7 days')`. When it returns false, call `markReviewed` with a system decision. The run's timer is durable, so nothing else is needed. Decide whether a late Update after the timeout gets 409, which it would, because the validator sees `decided`.

</details>

<details>
<summary><strong>You need to change the workflow while 10,000 jobs are waiting for review. How?</strong></summary>

Those runs will replay on the new code when the Update arrives. Use versioning: `patched('change-id')` branches in the workflow so old histories take the old path, or worker deployment versioning so old runs stay on old workers until they finish. Never deploy a non-compatible change without one of these. The project does this for its search attributes: `patched('search-attributes')` guards the new upserts, and the tests replay the recorded history of a run that was waiting for review before the change.

</details>

<details>
<summary><strong>Storage costs are growing faster than usage. What do you look at?</strong></summary>

Outputs are bigger than sources (about 400 MB against 200 MB per job here). Options: lifecycle rules to move old outputs to cheaper storage classes, deleting renditions that are never watched, regenerating rarely-used renditions on demand from the source, and confirming that the landing bucket's 1-day expiry works. The per-job prefix makes per-job and per-tenant accounting easy.

</details>
