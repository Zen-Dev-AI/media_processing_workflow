# `ingestion/`

Turns "a file landed in S3" into a job with a running workflow. It long-polls an SQS queue, and everything it does is safe to repeat, because SQS may deliver an event more than once.

## Files

| File                              | What it does                                              |
| --------------------------------- | --------------------------------------------------------- |
| `ingestion.consumer.ts`           | Starts and stops the polling with the app                 |
| `upload-event-source.ts`          | The `UploadEventSource` interface                         |
| `sqs-upload-event-source.ts`      | The SQS version: receive, hand over, delete when done     |
| `s3-event.ts`                     | Parses the S3 event JSON (Zod) and decodes the object key |
| `ingestion.service.ts`            | Creates the job and starts its workflow                   |
| `../jobs/job-workflow.starter.ts` | Starts `processJob` with the job ID as the workflow ID    |

## Data flow

```text
S3 ObjectCreated --> SQS --> SqsUploadEventSource
                               |
                               v
  IngestionService: HEAD the upload --> INSERT job (queued) --> start processJob
                               |
                 'done'  --> delete the message
                 'retry' --> leave it; SQS delivers it again after 30 s
                             (10 receives, then the dead-letter queue)
```

## Key code

### Creating the job

From `ingestion.service.ts`:

```ts
await this.db
  .insert(jobs)
  .values({
    id: jobId,
    status: 'queued',
    sourceKey: sourceKey(jobId),
    sourceFilename: upload.originalFilename,
    sourceSizeBytes: upload.sizeBytes,
    sourceContentType: upload.contentType,
  })
  .onConflictDoNothing({ target: jobs.id });

// 4. A job that already ended (e.g. failed after start retries) stays so.
const status = await this.findStatus(jobId);
if (status && isFinalJobStatus(status)) {
  return 'done';
}
```

The ID comes from the object key, so a repeated event hits the primary key and does nothing. The status check afterwards stops a late event from restarting a finished job.

### Starting the run once

From `../jobs/job-workflow.starter.ts`:

```ts
this.client.workflow.start(PROCESS_JOB_WORKFLOW, {
  args: [args],
  taskQueue: this.config.get('TEMPORAL_TASK_QUEUE', { infer: true }),
  // Workflow ID = job id, and never a second run for the same job:
  // fail if a run is in progress, reject reuse of a closed run's ID.
  workflowId: args.jobId,
  workflowIdConflictPolicy: 'FAIL',
  workflowIdReusePolicy: 'REJECT_DUPLICATE',
```

A second start with the same workflow ID is refused by Temporal, and that refusal counts as success.

### Giving up

From `ingestion.service.ts`:

```ts
} catch (err) {
  if (receiveCount >= this.maxStartAttempts) {
    this.logger.error(
      `Could not start processing job ${jobId} after ${receiveCount} attempts: ${String(err)}`,
    );
    await this.markStartFailed(jobId);
    return 'done';
  }
  this.logger.warn(
    `Starting job ${jobId} failed (attempt ${receiveCount} of ${this.maxStartAttempts}), will retry: ${String(err)}`,
  );
  return 'retry';
}
```

The queue does the retrying. After `INGESTION_MAX_START_ATTEMPTS` deliveries (5) the job is marked `failed`, so the user sees an answer instead of a job that stays `queued`.

## Not obvious from the code

- **Two different limits.** A failed _start_ gives up after 5 deliveries and marks the job. Any other error (Postgres down) throws, and after 10 deliveries SQS sets the event aside: see [`set-aside-events/`](../set-aside-events/README.md).
- **An event for a missing object is dropped.** The upload expired, or was already promoted by the worker.
- **Bad messages are dropped, not retried.** Retrying can't fix a message that isn't an S3 event.
- **S3 keys arrive form-encoded**, with `+` for spaces. `decodeS3EventKey` undoes that.
- **Stopping is in `onModuleDestroy`**, which Nest runs before it closes connections, so a message being handled can finish.
- **Known gap:** if a start succeeds but its answer is lost five times, the job says `failed` while a run exists. The run stops itself, because its first activity reports the job's status.

## Try it

In `ingestion.service.ts`, delete the `.onConflictDoNothing(...)` line. Which situations break? Then run:

```bash
pnpm --filter @repo/api exec vitest run ingestion.service
```

<details><summary>What happens</summary>

Five tests fail: a repeated event, events for jobs that already ended, and the retry after a failed start. All of them insert the same ID again.

</details>

## Related

- The idea: [Upload and ingestion](../../../../concepts/04-upload-and-ingestion.md), [Consistency and idempotency](../../../../concepts/06-consistency-and-idempotency.md)
