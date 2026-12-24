# `transcribe/`

Captions, made by Amazon Transcribe. The service takes from seconds to minutes, so nothing holds a worker slot while it runs: one activity starts the job, the workflow sleeps, and an event wakes it. [`analysis-events/`](../analysis-events) receives that event.

## Files

| File                                             | What it does                                           |
| ------------------------------------------------ | ------------------------------------------------------ |
| `speech-transcriber.ts`                          | The `SpeechTranscriber` interface                      |
| `transcribe-speech-transcriber.ts`               | The Amazon Transcribe version                          |
| `../analysis-events/analysis-event.ts`           | Names the job, and reads the job ID back from an event |
| `../analysis-events/analysis-events.consumer.ts` | Polls the queue and signals the workflow               |
| `../workflows/analysis.ts`                       | The workflow's side: wait for the signal, or check     |
| `../activities/captions.activities.ts`           | Start, check, store, clean up                          |

## Data flow

```text
startCaptions --> Transcribe job (reads preview.mp4, writes analysis/transcribe/)
                       | "Transcribe Job State Change"
                       v
                  EventBridge rule --> SQS --> AnalysisEventsConsumer
                                                  | signal analysisJobEnded
workflow, asleep  <-------------------------------+
  --> finishCaptions: copy to outputs/captions.vtt
  --> markStepSucceeded, with the language
  --> removeCaptionsJob
```

## Key code

### Starting twice is fine

From `transcribe-speech-transcriber.ts`:

```ts
try {
  await this.transcribe.send(
    new StartTranscriptionJobCommand({
      TranscriptionJobName: request.name,
      IdentifyLanguage: true,
      Media: { MediaFileUri: `s3://${this.bucket}/${request.inputKey}` },
      OutputBucketName: this.bucket,
      OutputKey: request.outputPrefix,
      Subtitles: { Formats: ['vtt'] },
    }),
  );
} catch (err) {
  // The name is taken: an earlier attempt started it (D4).
  if (err instanceof ConflictException) return;
  throw err;
}
```

The job name contains the media job's ID. If the first start worked but its answer was lost, the retry gets a conflict, which means "already started".

### Waiting for an event that may never come

From `../workflows/analysis.ts`:

```ts
return async (providerJobId, check) => {
  for (let checks = 0; checks < ANALYSIS_MAX_CHECKS; checks++) {
    const signalled = await condition(
      () => ended.has(providerJobId),
      ANALYSIS_CHECK_INTERVAL,
    );
    const result = signalled
      ? ended.get(providerJobId)!
      : await checkOrRunning(check);
    if (result.status === 'completed') return;
    if (result.status === 'failed') {
      throw new Error(result.failureReason ?? 'Analysis failed');
    }
  }
  throw new Error('Timed out');
};
```

EventBridge delivery is best effort. The workflow waits for the signal, and asks the service itself every 10 minutes. A lost event costs time, not the captions. After six checks the step fails with `Timed out`.

## Not obvious from the code

- **A failed step here never fails the job.** The reviewer sees the failure and can still decide.
- **When it's skipped:** no audio, over an hour long, no preview, or `CAPTIONS_ENABLED=false`. An audio-only file does get captions.
- **The signal can arrive early.** The handler is registered at the start of the run and keeps results by job name.
- **The name prefix is the stage.** Transcribe jobs and events are account-wide, and the prefix keeps `dev` events out of `staging`.
- **An event for a finished run is deleted**, since there's nobody left to tell.
- **It costs money**: about $0.024 per minute of audio.

## Try it

In `transcribe-speech-transcriber.ts`, delete the `ConflictException` line. When would a user notice? Then run:

```bash
pnpm --filter @repo/worker exec vitest run src/transcribe
```

<details><summary>What happens</summary>

One test fails, "counts a taken name as already started". In production, one lost response would make every retry fail, and the captions step with it, while Transcribe finishes the job.

</details>

## Related

- The idea: [Workflow orchestration](../../../../concepts/05-workflow-orchestration.md)
- The queue, the rule and the permissions: [`infra/`](../../../../infra/README.md)
