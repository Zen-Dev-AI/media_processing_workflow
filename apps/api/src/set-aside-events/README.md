# `set-aside-events/`

An upload event that fails on all 10 deliveries is moved by SQS to a dead-letter queue: set aside, not lost. This folder lets someone look at those events and send them back.

## Files

| File                             | What it does                                               |
| -------------------------------- | ---------------------------------------------------------- |
| `set-aside-events.controller.ts` | The two routes under `/ingestion/set-aside-events`         |
| `set-aside-events.service.ts`    | Combines count, events and latest move; maps errors to 409 |
| `set-aside-event-queue.ts`       | The `SetAsideEventQueue` interface                         |
| `sqs-set-aside-event-queue.ts`   | The SQS version                                            |

## Data flow

```text
GET  /ingestion/set-aside-events          --> {count, events (up to 10), move}
POST /ingestion/set-aside-events/redrive  --> 202, or 409 while a move is running
       SQS moves DLQ --> upload queue --> ingestion/ handles each as a new delivery
```

## Key code

### Looking without taking

From `sqs-set-aside-event-queue.ts`:

```ts
for (let call = 0; call < PEEK_MAX_CALLS && found.size < max; call++) {
  const { Messages = [] } = await this.sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: this.dlqUrl,
      MaxNumberOfMessages: 10,
      // Visible again at once: listing never hides or takes an event.
      VisibilityTimeout: 0,
      WaitTimeSeconds: 1,
      MessageSystemAttributeNames: [
        'ApproximateFirstReceiveTimestamp',
        'ApproximateReceiveCount',
      ],
    }),
  );
  // With a zero visibility timeout one call can return a message twice.
  for (const message of Messages) {
    if (message.MessageId && found.size < max) {
      found.set(message.MessageId, toEvent(message));
    }
  }
}
```

SQS has no "peek". Receiving with a visibility timeout of zero is the closest thing: each message stays visible to everyone. One receive can return the same message again, so the results go in a map by message ID.

### Sending them back

From `sqs-set-aside-event-queue.ts`:

```ts
async startRedrive(): Promise<void> {
  if ((await this.latestMove())?.status === 'running') {
    throw new MoveInProgressError();
  }
  // The destination is explicit: without it SQS returns each message to
  // the queue it came from, and fails for messages sent here directly.
  await this.sqs.send(
    new StartMessageMoveTaskCommand({
      SourceArn: this.dlqArn,
      DestinationArn: this.queueArn,
    }),
  );
}
```

SQS does the moving at its own pace. The destination is named because, without it, SQS returns messages to the queue they came from, and fails for messages put on the DLQ directly.

## Not obvious from the code

- **Redriving is safe** only because ingestion creates at most one job per upload.
- **Counts are approximate** and lag a few seconds behind.
- **A move can miss a new event.** SQS decides what to move from that same count, so a move started right after an event arrives can finish with 0 moved. The page offers the action again.
- **Looking raises the receive count** shown for each event.

## Try it

In `sqs-set-aside-event-queue.ts`, change `VisibilityTimeout: 0` to `30`. What would a second person opening the page see? Then run:

```bash
pnpm --filter @repo/api exec vitest run set-aside
```

<details><summary>What happens</summary>

One test fails. On real SQS the second person would see an empty list for up to 30 seconds.

</details>

## Related

- The idea: [Dead letters](../../../../concepts/04-upload-and-ingestion.md#dead-letters-set-aside-not-lost)
