# 12. Interview questions

The questions that cut across the whole system: the whiteboard round, and curveballs that ask you to change the design. Questions about one topic are at the end of that topic's page, under "Check yourself".

Try to answer each one out loud before opening the answer. A strong answer names the tradeoff, not just the choice.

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
