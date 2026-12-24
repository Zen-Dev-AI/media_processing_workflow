import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  type SubmitReviewInput,
  transcodeTaskQueue,
} from '@repo/contracts/processing';
import { STEP_LABELS, STEP_NAMES } from '@repo/contracts/steps';
import type { MediaMetadata } from '@repo/contracts/uploads';
import { JOB_SEARCH_ATTRIBUTES } from '@repo/contracts/workflow-attributes';
import {
  WorkflowFailedError,
  type WorkflowHandle,
  WorkflowClient,
  WorkflowUpdateFailedError,
} from '@temporalio/client';
import {
  ApplicationFailure,
  defaultPayloadConverter,
} from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
  type WorkflowBundleWithSourceMap,
} from '@temporalio/worker';
import { type Mock, vi } from 'vitest';
import type { JobActivities } from '../activities/activities.js';
import { UNSUPPORTED_MEDIA_MESSAGE } from '../probe/media-probe.js';
import { SOURCE_MISSING_MESSAGE } from '../storage/media-storage.js';
import { THUMBNAIL_FAILED_MESSAGE } from '../transcode/media-transcoder.js';

/** clip.mp4: 320x240, so only the 360p rendition runs. */
const VIDEO: MediaMetadata = {
  container: {
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    durationSeconds: 1,
    bitRate: 84832,
  },
  video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
  audio: { codec: 'aac', channels: 1, sampleRate: 44100 },
};
const AUDIO: MediaMetadata = { ...VIDEO, video: null };

/** What a step activity returns: which attempt did it, and since when. */
const ATTEMPT = { attempt: 2, startedAt: '2026-12-24T10:00:00.000Z' };
/** Tells a step activity to leave its success to the workflow. */
const BY_WORKFLOW = { workflowRecordsSuccess: true };

const REVIEWER = '5a1d0c4e-0000-4000-8000-000000000001';
const APPROVE: SubmitReviewInput = {
  decision: 'approve',
  note: null,
  reviewerId: REVIEWER,
};

// Workflow tests run on Temporal's time-skipping test server: the SDK
// downloads it on first run and caches it. Timers, including retry backoff,
// are skipped, so retry paths run instantly. Activities are mocks: this
// tests the workflow's orchestration only.

const TASK_QUEUE = 'process-job-workflow-test';

/** The server API's IndexedValueType numbers. */
const INDEXED_VALUE_TYPES = { KEYWORD: 2, INT: 3, DOUBLE: 4, BOOL: 5 };

type Mocks = { [K in keyof JobActivities]: Mock };

/** A promise the test resolves itself. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('processJob workflow', () => {
  let env: TestWorkflowEnvironment;
  let bundle: WorkflowBundleWithSourceMap;

  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger('ERROR') });
    env = await TestWorkflowEnvironment.createTimeSkipping();
    await env.connection.operatorService.addSearchAttributes({
      namespace: env.namespace,
      searchAttributes: Object.fromEntries(
        Object.values(JOB_SEARCH_ATTRIBUTES).map(({ name, type }) => [
          name,
          INDEXED_VALUE_TYPES[type],
        ]),
      ),
    });
    bundle = await bundleWorkflowCode({
      workflowsPath: fileURLToPath(
        new URL('./process-job.workflow.ts', import.meta.url),
      ),
      logger: new DefaultLogger('ERROR'),
    });
  }, 180_000);

  afterAll(async () => {
    await env?.teardown();
  });

  function mockActivities(overrides: Partial<Mocks> = {}): Mocks {
    return {
      markRunning: vi.fn(async () => 'running'),
      markFailed: vi.fn(async () => {}),
      markAwaitingReview: vi.fn(async () => {}),
      markReviewed: vi.fn(async () => {}),
      markStepFailed: vi.fn(async () => {}),
      markStepSucceeded: vi.fn(async () => {}),
      markStepsSkipped: vi.fn(async () => {}),
      promoteSource: vi.fn(async () => ATTEMPT),
      probeMedia: vi.fn(async () => ({ ...VIDEO, stepAttempt: ATTEMPT })),
      createThumbnail: vi.fn(async () => ATTEMPT),
      createPreview: vi.fn(async () => ATTEMPT),
      createHlsRendition: vi.fn(async () => ATTEMPT),
      writeHlsPlaylist: vi.fn(async () => ATTEMPT),
      // Off unless a test is about captions.
      startCaptions: vi.fn(async () => ({ disabled: true })),
      checkCaptions: vi.fn(async () => ({ status: 'running' })),
      finishCaptions: vi.fn(async () => ({ language: 'en-US' })),
      removeCaptionsJob: vi.fn(async () => {}),
      ...overrides,
    };
  }

  interface Started {
    jobId: string;
    handle: WorkflowHandle;
    /** Settles when the run ends: its result, or the error. */
    outcome: Promise<unknown>;
  }

  /**
   * Starts a run with a main-queue and a transcode-queue worker.
   *
   * Awaiting a result on the time-skipping client lets the test server jump
   * time forward whenever the run is idle, which retry backoff needs. A run
   * idle at the review gate has no timer, so the server would jump to the
   * run's timeout: runs that reach the gate pass `skipTime: false`, and their
   * result is awaited on a client that does not skip time.
   */
  async function start(
    activities: Mocks,
    { skipTime = true } = {},
  ): Promise<Started> {
    const jobId = randomUUID();
    const options = { connection: env.nativeConnection, activities } as const;
    const main = await Worker.create({
      ...options,
      taskQueue: TASK_QUEUE,
      workflowBundle: bundle,
    });
    const transcode = await Worker.create({
      ...options,
      taskQueue: transcodeTaskQueue(TASK_QUEUE),
    });
    const handle = await env.client.workflow.start('processJob', {
      args: [{ jobId }],
      workflowId: jobId,
      taskQueue: TASK_QUEUE,
    });
    const result = skipTime
      ? handle.result()
      : new WorkflowClient({ connection: env.connection })
          .getHandle(jobId)
          .result();
    const outcome = transcode.runUntil(main.runUntil(result)).then(
      (result) => result,
      (err: unknown) => err,
    );
    return { jobId, handle, outcome };
  }

  /** Starts a run and waits until it is waiting for review. */
  async function startAndAwaitReview(activities: Mocks): Promise<Started> {
    const reached = deferred();
    activities.markAwaitingReview.mockImplementation(async () => {
      reached.resolve();
    });
    const started = await start(activities, { skipTime: false });
    await reached.promise;
    return started;
  }

  async function expectRefused(
    handle: WorkflowHandle,
    review: Partial<SubmitReviewInput>,
    type: string,
  ) {
    const err = await handle
      .executeUpdate('submitReview', { args: [{ ...APPROVE, ...review }] })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkflowUpdateFailedError);
    expect((err as WorkflowUpdateFailedError).cause).toMatchObject({ type });
  }

  function calledBefore(a: Mock, b: Mock): boolean {
    return (
      Math.max(...a.mock.invocationCallOrder) <
      Math.min(...b.mock.invocationCallOrder)
    );
  }

  it('video: makes every output, waits for review, and ends approved', async () => {
    const activities = mockActivities();
    const { jobId, handle, outcome } = await startAndAwaitReview(activities);

    expect(activities.markRunning).toHaveBeenCalledWith(jobId);
    expect(activities.markStepsSkipped).toHaveBeenCalledWith(jobId, [
      'hls_720p',
      'hls_1080p',
    ]);
    expect(activities.createThumbnail).toHaveBeenCalledWith(
      jobId,
      VIDEO,
      BY_WORKFLOW,
    );
    expect(activities.createPreview).toHaveBeenCalledWith(
      jobId,
      VIDEO,
      BY_WORKFLOW,
    );
    expect(activities.createHlsRendition).toHaveBeenCalledTimes(1);
    expect(activities.createHlsRendition).toHaveBeenCalledWith(
      jobId,
      '360p',
      VIDEO,
      BY_WORKFLOW,
    );
    expect(activities.writeHlsPlaylist).toHaveBeenCalledWith(
      jobId,
      ['360p'],
      VIDEO,
      BY_WORKFLOW,
    );
    expect(
      calledBefore(activities.createHlsRendition, activities.writeHlsPlaylist),
    ).toBe(true);
    for (const output of [
      activities.createThumbnail,
      activities.createPreview,
      activities.writeHlsPlaylist,
    ]) {
      expect(calledBefore(output, activities.markAwaitingReview)).toBe(true);
    }
    expect(activities.markReviewed).not.toHaveBeenCalled();

    const answer = await handle.executeUpdate('submitReview', {
      args: [APPROVE],
    });

    expect(answer).toEqual({ status: 'succeeded', note: null });
    expect(await outcome).toEqual({ status: 'succeeded', note: null });
    expect(activities.markReviewed).toHaveBeenCalledWith(jobId, APPROVE);
    expect(activities.markFailed).not.toHaveBeenCalled();
    expect(activities.markStepFailed).not.toHaveBeenCalled();
  }, 60_000);

  it('records each step as succeeded, before the steps that follow it', async () => {
    const activities = mockActivities();
    const { jobId, handle, outcome } = await startAndAwaitReview(activities);

    const recorded = activities.markStepSucceeded.mock.calls;
    expect(new Set(recorded.map(([, step]) => step))).toEqual(
      new Set([
        'promote',
        'probe',
        'thumbnail',
        'preview',
        'hls_360p',
        'hls_playlist',
      ]),
    );
    expect(recorded).toHaveLength(6);
    expect(recorded).toContainEqual([jobId, 'preview', ATTEMPT]);
    expect(recorded).toContainEqual([
      jobId,
      'probe',
      { ...ATTEMPT, metadata: VIDEO },
    ]);
    const orderOf = (step: string) =>
      activities.markStepSucceeded.mock.invocationCallOrder[
        recorded.findIndex(([, name]) => name === step)
      ]!;
    expect(orderOf('promote')).toBeLessThan(
      activities.probeMedia.mock.invocationCallOrder[0]!,
    );
    expect(orderOf('hls_360p')).toBeLessThan(
      activities.writeHlsPlaylist.mock.invocationCallOrder[0]!,
    );
    await handle.executeUpdate('submitReview', { args: [APPROVE] });
    await outcome;
  }, 60_000);

  // Spec "Database outages only delay processing".
  it('waits out a long outage without doing finished work again', async () => {
    let failures = 0;
    const activities = mockActivities({
      markStepSucceeded: vi.fn(async (_jobId: string, step: string) => {
        // About 5 minutes of the status writes' backoff.
        if (step === 'preview' && failures < 14) {
          failures++;
          throw new Error('connect ECONNREFUSED');
        }
      }),
      // Ends the run without a review, so time can be skipped.
      createThumbnail: vi.fn(async () => {
        throw ApplicationFailure.nonRetryable(THUMBNAIL_FAILED_MESSAGE);
      }),
    });

    const { jobId, outcome } = await start(activities);
    await outcome;

    expect(failures).toBe(14);
    expect(activities.createPreview).toHaveBeenCalledTimes(1);
    expect(activities.markStepFailed).toHaveBeenCalledTimes(1);
    expect(activities.markFailed).toHaveBeenCalledWith(
      jobId,
      `thumbnail: ${THUMBNAIL_FAILED_MESSAGE}`,
    );
  }, 60_000);

  it('carries on when an old worker did a step and returned nothing', async () => {
    const activities = mockActivities({
      createPreview: vi.fn(async () => {}),
      probeMedia: vi.fn(async () => VIDEO),
    });
    const { jobId, handle, outcome } = await startAndAwaitReview(activities);

    expect(activities.markStepSucceeded).toHaveBeenCalledWith(
      jobId,
      'preview',
      {},
    );
    await handle.executeUpdate('submitReview', { args: [APPROVE] });
    expect(await outcome).toEqual({ status: 'succeeded', note: null });
  }, 60_000);

  it('audio only: makes just the preview, then waits for review', async () => {
    const activities = mockActivities({ probeMedia: vi.fn(async () => AUDIO) });
    const { jobId, handle, outcome } = await startAndAwaitReview(activities);

    expect(activities.markStepsSkipped).toHaveBeenCalledWith(jobId, [
      'thumbnail',
      'hls_360p',
      'hls_720p',
      'hls_1080p',
      'hls_playlist',
    ]);
    expect(activities.createPreview).toHaveBeenCalledWith(
      jobId,
      AUDIO,
      BY_WORKFLOW,
    );
    expect(activities.createThumbnail).not.toHaveBeenCalled();
    expect(activities.createHlsRendition).not.toHaveBeenCalled();
    expect(activities.writeHlsPlaylist).not.toHaveBeenCalled();

    await handle.executeUpdate('submitReview', { args: [APPROVE] });
    expect(await outcome).toEqual({ status: 'succeeded', note: null });
  }, 60_000);

  it('a rejection with a note completes the run as rejected', async () => {
    const activities = mockActivities();
    const { jobId, handle, outcome } = await startAndAwaitReview(activities);
    const reject: SubmitReviewInput = {
      decision: 'reject',
      note: 'Audio out of sync',
      reviewerId: REVIEWER,
    };

    await handle.executeUpdate('submitReview', { args: [reject] });

    expect(await outcome).toEqual({
      status: 'rejected',
      note: 'Audio out of sync',
    });
    expect(activities.markReviewed).toHaveBeenCalledWith(jobId, reject);
    expect(activities.markFailed).not.toHaveBeenCalled();
  }, 60_000);

  it.each([null, '   '])(
    'refuses a rejection with note %j, and keeps waiting',
    async (note) => {
      const activities = mockActivities();
      const { handle, outcome } = await startAndAwaitReview(activities);

      await expectRefused(handle, { decision: 'reject', note }, 'NoteRequired');

      expect(activities.markReviewed).not.toHaveBeenCalled();
      await handle.executeUpdate('submitReview', { args: [APPROVE] });
      expect(await outcome).toEqual({ status: 'succeeded', note: null });
      expect(activities.markReviewed).toHaveBeenCalledTimes(1);
    },
    60_000,
  );

  it('refuses a review while the outputs are still being made', async () => {
    const previewStarted = deferred();
    const releasePreview = deferred();
    const activities = mockActivities({
      createPreview: vi.fn(async () => {
        previewStarted.resolve();
        await releasePreview.promise;
      }),
    });
    const reached = deferred();
    activities.markAwaitingReview.mockImplementation(async () => {
      reached.resolve();
    });
    const { handle, outcome } = await start(activities, { skipTime: false });
    await previewStarted.promise;

    await expectRefused(handle, {}, 'NotAwaitingReview');

    expect(activities.markReviewed).not.toHaveBeenCalled();
    releasePreview.resolve();
    await reached.promise;
    await handle.executeUpdate('submitReview', { args: [APPROVE] });
    expect(await outcome).toEqual({ status: 'succeeded', note: null });
  }, 60_000);

  it('accepts a decision sent while the awaiting_review status is being written', async () => {
    const writing = deferred();
    const releaseWrite = deferred();
    const activities = mockActivities({
      markAwaitingReview: vi.fn(async () => {
        writing.resolve();
        await releaseWrite.promise;
      }),
    });
    const { jobId, handle, outcome } = await start(activities, {
      skipTime: false,
    });
    await writing.promise;

    const answer = handle.executeUpdate('submitReview', { args: [APPROVE] });
    // Give the decision time to arrive before the status write finishes.
    await new Promise((r) => setTimeout(r, 200));
    expect(activities.markReviewed).not.toHaveBeenCalled();
    releaseWrite.resolve();

    expect(await answer).toEqual({ status: 'succeeded', note: null });
    expect(await outcome).toEqual({ status: 'succeeded', note: null });
    expect(
      calledBefore(activities.markAwaitingReview, activities.markReviewed),
    ).toBe(true);
    expect(activities.markReviewed).toHaveBeenCalledWith(jobId, APPROVE);
  }, 60_000);

  it('refuses a second decision while the first is being recorded', async () => {
    const recording = deferred();
    const releaseRecording = deferred();
    const activities = mockActivities({
      markReviewed: vi.fn(async () => {
        recording.resolve();
        await releaseRecording.promise;
      }),
    });
    const { handle, outcome } = await startAndAwaitReview(activities);

    const first = handle.executeUpdate('submitReview', { args: [APPROVE] });
    await recording.promise;
    await expectRefused(
      handle,
      { decision: 'reject', note: 'Too late' },
      'NotAwaitingReview',
    );
    releaseRecording.resolve();

    expect(await first).toEqual({ status: 'succeeded', note: null });
    expect(await outcome).toEqual({ status: 'succeeded', note: null });
    expect(activities.markReviewed).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('a failed thumbnail fails the job once the other outputs finish, without review', async () => {
    const activities = mockActivities({
      createThumbnail: vi.fn(async () => {
        throw new Error(THUMBNAIL_FAILED_MESSAGE);
      }),
    });

    const { jobId, outcome } = await start(activities);
    const err = await outcome;

    const message = `thumbnail: ${THUMBNAIL_FAILED_MESSAGE}`;
    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect((err as WorkflowFailedError).cause?.message).toBe(message);
    expect(activities.createThumbnail).toHaveBeenCalledTimes(3);
    expect(activities.markStepFailed).toHaveBeenCalledWith(
      jobId,
      'thumbnail',
      THUMBNAIL_FAILED_MESSAGE,
    );
    expect(activities.createPreview).toHaveBeenCalled();
    expect(activities.writeHlsPlaylist).toHaveBeenCalled();
    expect(activities.markStepsSkipped).toHaveBeenCalledWith(jobId, [
      'qc_review',
    ]);
    expect(activities.markFailed).toHaveBeenCalledWith(jobId, message);
    expect(activities.markFailed).toHaveBeenCalledTimes(1);
    expect(activities.markAwaitingReview).not.toHaveBeenCalled();
  }, 60_000);

  it('uses the first failed step in step order for the job message', async () => {
    const activities = mockActivities({
      createPreview: vi.fn(async () => {
        throw ApplicationFailure.nonRetryable('Transcoding failed');
      }),
      createThumbnail: vi.fn(async () => {
        // Fails later in time, but comes first in step order.
        await new Promise((r) => setTimeout(r, 50));
        throw ApplicationFailure.nonRetryable(THUMBNAIL_FAILED_MESSAGE);
      }),
    });

    const { jobId, outcome } = await start(activities);
    await outcome;

    expect(activities.markFailed).toHaveBeenCalledWith(
      jobId,
      `thumbnail: ${THUMBNAIL_FAILED_MESSAGE}`,
    );
  }, 60_000);

  it('skips hls_playlist when no rendition was made', async () => {
    const activities = mockActivities({
      createHlsRendition: vi.fn(async () => {
        throw ApplicationFailure.nonRetryable('Transcoding failed');
      }),
    });

    const { jobId, outcome } = await start(activities);
    await outcome;

    expect(activities.writeHlsPlaylist).not.toHaveBeenCalled();
    expect(activities.markStepsSkipped).toHaveBeenCalledWith(jobId, [
      'hls_playlist',
    ]);
    expect(activities.markFailed).toHaveBeenCalledWith(
      jobId,
      'hls_360p: Transcoding failed',
    );
  }, 60_000);

  it('a failed probe skips every later step and fails the job', async () => {
    const activities = mockActivities({
      probeMedia: vi.fn(async () => {
        // What MediaActivities throws for UnsupportedMediaError.
        throw ApplicationFailure.nonRetryable(
          UNSUPPORTED_MEDIA_MESSAGE,
          'UnsupportedMedia',
        );
      }),
    });

    const { jobId, outcome } = await start(activities);
    const err = await outcome;

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect(activities.probeMedia).toHaveBeenCalledTimes(1);
    expect(activities.markStepFailed).toHaveBeenCalledWith(
      jobId,
      'probe',
      UNSUPPORTED_MEDIA_MESSAGE,
    );
    expect(activities.markStepsSkipped).toHaveBeenCalledWith(
      jobId,
      STEP_NAMES.slice(2),
    );
    expect(activities.markFailed).toHaveBeenCalledWith(
      jobId,
      `probe: ${UNSUPPORTED_MEDIA_MESSAGE}`,
    );
    expect(activities.createThumbnail).not.toHaveBeenCalled();
    expect(activities.createPreview).not.toHaveBeenCalled();
    expect(activities.markAwaitingReview).not.toHaveBeenCalled();
  }, 60_000);

  it('fails a missing source after one attempt, without probing', async () => {
    const activities = mockActivities({
      promoteSource: vi.fn(async () => {
        // What MediaActivities throws for SourceMissingError.
        throw ApplicationFailure.nonRetryable(
          SOURCE_MISSING_MESSAGE,
          'SourceMissing',
        );
      }),
    });

    const { jobId, outcome } = await start(activities);
    const err = await outcome;

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect(activities.promoteSource).toHaveBeenCalledTimes(1);
    expect(activities.probeMedia).not.toHaveBeenCalled();
    expect(activities.markStepsSkipped).toHaveBeenCalledWith(
      jobId,
      STEP_NAMES.slice(1),
    );
    expect(activities.markFailed).toHaveBeenCalledWith(
      jobId,
      `promote: ${SOURCE_MISSING_MESSAGE}`,
    );
  }, 60_000);

  it.each(['promoteSource', 'probeMedia'] as const)(
    'retries a failing %s 5 times, then records the failure',
    async (activity) => {
      const activities = mockActivities({
        [activity]: vi.fn(async () => {
          throw new Error('Connection refused');
        }),
      });

      const { jobId, outcome } = await start(activities);
      const err = await outcome;

      const step = activity === 'promoteSource' ? 'promote' : 'probe';
      expect(err).toBeInstanceOf(WorkflowFailedError);
      expect(activities[activity]).toHaveBeenCalledTimes(5);
      expect(activities.markFailed).toHaveBeenCalledWith(
        jobId,
        `${step}: Connection refused`,
      );
    },
    60_000,
  );

  // stop-run-for-ended-job: a run that starts for a job the API already
  // marked failed (a start that timed out but reached Temporal) does nothing.
  it.each([
    ['failed', 'Job is failed; processing skipped'],
    [null, 'Job is missing; processing skipped'],
  ])(
    'stops without touching the job when markRunning returns %s',
    async (status, message) => {
      const activities = mockActivities({
        markRunning: vi.fn(async () => status),
      });

      const { outcome } = await start(activities);
      const err = await outcome;

      expect(err).toBeInstanceOf(WorkflowFailedError);
      expect((err as WorkflowFailedError).cause).toMatchObject({
        type: 'JobNotRunnable',
        message,
        nonRetryable: true,
      });
      expect(activities.markRunning).toHaveBeenCalledTimes(1);
      for (const [name, mock] of Object.entries(activities)) {
        if (name !== 'markRunning') expect(mock).not.toHaveBeenCalled();
      }
    },
    60_000,
  );

  it('carries on when markRunning has no result (recorded before the change, design D3)', async () => {
    const activities = mockActivities({
      markRunning: vi.fn(async () => undefined),
    });
    const { handle, outcome } = await startAndAwaitReview(activities);

    await handle.executeUpdate('submitReview', { args: [APPROVE] });

    expect(await outcome).toEqual({ status: 'succeeded', note: null });
    expect(activities.promoteSource).toHaveBeenCalled();
  }, 60_000);

  it('records a failure that happens before processing starts', async () => {
    const activities = mockActivities({
      markRunning: vi.fn(async () => {
        throw ApplicationFailure.nonRetryable('Job not found', 'JobNotFound');
      }),
    });

    const { jobId, outcome } = await start(activities);
    const err = await outcome;

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect(activities.promoteSource).not.toHaveBeenCalled();
    expect(activities.markFailed).toHaveBeenCalledWith(jobId, 'Job not found');
  }, 60_000);

  describe('captions', () => {
    const NAME = 'MediaIngestion-test-captions-1';
    const DONE = {
      service: 'transcribe',
      providerJobId: NAME,
      status: 'completed',
    };

    /** Captions on: resolves `begun` once the transcription was started. */
    function withCaptions(overrides: Partial<Mocks> = {}) {
      const begun = deferred();
      const reviewed = deferred();
      const activities = mockActivities({
        startCaptions: vi.fn(async () => {
          begun.resolve();
          return { disabled: false, providerJobId: NAME, ...ATTEMPT };
        }),
        markAwaitingReview: vi.fn(async () => reviewed.resolve()),
        ...overrides,
      });
      return { activities, begun: begun.promise, reviewed: reviewed.promise };
    }

    async function approve({ handle, outcome }: Started) {
      await handle.executeUpdate('submitReview', { args: [APPROVE] });
      expect(await outcome).toEqual({ status: 'succeeded', note: null });
    }

    it('starts after the preview, and holds the review until the event arrives', async () => {
      const { activities, begun, reviewed } = withCaptions();
      const run = await start(activities, { skipTime: false });
      await begun;

      expect(
        calledBefore(activities.createPreview, activities.startCaptions),
      ).toBe(true);
      expect(activities.markAwaitingReview).not.toHaveBeenCalled();

      await run.handle.signal('analysisJobEnded', DONE);
      await reviewed;

      expect(activities.finishCaptions).toHaveBeenCalledWith(
        run.jobId,
        NAME,
        BY_WORKFLOW,
      );
      expect(activities.markStepSucceeded).toHaveBeenCalledWith(
        run.jobId,
        'captions',
        { ...ATTEMPT, captionsLanguage: 'en-US' },
      );
      // Only once the language is stored: a repeat needs the service job.
      expect(activities.removeCaptionsJob).toHaveBeenCalledWith(NAME);
      expect(
        calledBefore(
          activities.markStepSucceeded,
          activities.removeCaptionsJob,
        ),
      ).toBe(true);
      expect(
        calledBefore(activities.finishCaptions, activities.markAwaitingReview),
      ).toBe(true);
      expect(activities.checkCaptions).not.toHaveBeenCalled();
      await approve(run);
    }, 60_000);

    it('keeps the first result: a repeated event changes nothing', async () => {
      const { activities, begun, reviewed } = withCaptions();
      const run = await start(activities, { skipTime: false });
      await begun;

      await run.handle.signal('analysisJobEnded', DONE);
      await run.handle.signal('analysisJobEnded', {
        ...DONE,
        status: 'failed',
        failureReason: 'late',
      });
      await reviewed;

      expect(activities.finishCaptions).toHaveBeenCalledTimes(1);
      expect(activities.markStepFailed).not.toHaveBeenCalled();
      await approve(run);
    }, 60_000);

    it('ignores the event of another service job', async () => {
      const { activities, begun, reviewed } = withCaptions({
        checkCaptions: vi.fn(async () => ({ status: 'completed' })),
      });
      const run = await start(activities, { skipTime: false });
      await begun;

      await run.handle.signal('analysisJobEnded', {
        ...DONE,
        providerJobId: 'another',
        status: 'failed',
      });
      await env.sleep('11 minutes');
      await reviewed;

      expect(activities.markStepFailed).not.toHaveBeenCalled();
      expect(activities.finishCaptions).toHaveBeenCalledTimes(1);
      await approve(run);
    }, 60_000);

    it('asks the service after 10 minutes when the event is lost', async () => {
      const { activities, begun, reviewed } = withCaptions({
        checkCaptions: vi
          .fn()
          .mockResolvedValueOnce({ status: 'running' })
          .mockResolvedValue({ status: 'completed' }),
      });
      const run = await start(activities, { skipTime: false });
      await begun;
      expect(activities.checkCaptions).not.toHaveBeenCalled();

      await env.sleep('21 minutes');
      await reviewed;

      expect(activities.checkCaptions).toHaveBeenCalledTimes(2);
      expect(activities.finishCaptions).toHaveBeenCalledTimes(1);
      await approve(run);
    }, 60_000);

    it('times out after an hour, and the job still goes to review', async () => {
      const { activities, begun, reviewed } = withCaptions();
      const run = await start(activities, { skipTime: false });
      await begun;

      await env.sleep('61 minutes');
      await reviewed;

      expect(activities.checkCaptions).toHaveBeenCalledTimes(6);
      expect(activities.markStepFailed).toHaveBeenCalledWith(
        run.jobId,
        'captions',
        'Timed out',
      );
      await approve(run);
    }, 60_000);

    it('records a failed transcription, and the job still goes to review', async () => {
      const { activities, begun, reviewed } = withCaptions();
      const run = await start(activities, { skipTime: false });
      await begun;

      await run.handle.signal('analysisJobEnded', {
        ...DONE,
        status: 'failed',
        failureReason: 'The audio is unreadable',
      });
      await reviewed;

      expect(activities.markStepFailed).toHaveBeenCalledWith(
        run.jobId,
        'captions',
        'The audio is unreadable',
      );
      expect(activities.finishCaptions).not.toHaveBeenCalled();
      expect(activities.markFailed).not.toHaveBeenCalled();
      await approve(run);
    }, 60_000);

    it.each([
      ['captions are off for the stage', {}, true],
      [
        'the source has no audio',
        { probeMedia: vi.fn(async () => ({ ...VIDEO, audio: null })) },
        false,
      ],
      [
        'the source is longer than an hour',
        {
          probeMedia: vi.fn(async () => ({
            ...VIDEO,
            container: { ...VIDEO.container, durationSeconds: 3601 },
          })),
        },
        false,
      ],
    ])(
      'skips the step when %s',
      async (_why, overrides, asked) => {
        const activities = mockActivities(overrides);
        const run = await startAndAwaitReview(activities);

        expect(activities.markStepsSkipped).toHaveBeenCalledWith(run.jobId, [
          'captions',
        ]);
        expect(activities.startCaptions).toHaveBeenCalledTimes(asked ? 1 : 0);
        expect(activities.finishCaptions).not.toHaveBeenCalled();
        await approve(run);
      },
      60_000,
    );

    it('skips the step when the preview failed', async () => {
      const activities = mockActivities({
        createPreview: vi.fn(async () => {
          throw ApplicationFailure.nonRetryable('Transcoding failed');
        }),
      });
      const { jobId, outcome } = await start(activities);

      expect(await outcome).toBeInstanceOf(WorkflowFailedError);
      expect(activities.markStepsSkipped).toHaveBeenCalledWith(jobId, [
        'captions',
      ]);
      expect(activities.startCaptions).not.toHaveBeenCalled();
    }, 60_000);
  });

  describe('what the run shows in Temporal', () => {
    async function attributes(handle: WorkflowHandle) {
      const { typedSearchAttributes } = await handle.describe();
      return Object.fromEntries(
        typedSearchAttributes
          .getAll()
          .filter(({ key }) =>
            Object.values(JOB_SEARCH_ATTRIBUTES).some(
              ({ name }) => name === key.name,
            ),
          )
          .map(({ key, value }) => [key.name, value]),
      );
    }

    async function currentDetails(handle: WorkflowHandle): Promise<string> {
      const metadata = await handle.query<{ currentDetails?: string }>(
        '__temporal_workflow_metadata',
      );
      return metadata.currentDetails ?? '';
    }

    /** Each activity's summary, by the first argument that tells calls apart. */
    async function summaries(handle: WorkflowHandle): Promise<string[]> {
      const { events } = await handle.fetchHistory();
      return (events ?? [])
        .filter((e) => e.activityTaskScheduledEventAttributes)
        .map((e) =>
          e.userMetadata?.summary
            ? defaultPayloadConverter.fromPayload<string>(
                e.userMetadata.summary,
              )
            : '(none)',
        );
    }

    it('indexes a running job, then one waiting for review, then approved', async () => {
      const probed = deferred<MediaMetadata>();
      const probing = deferred();
      const activities = mockActivities({
        probeMedia: vi.fn(() => {
          probing.resolve();
          return probed.promise;
        }),
      });
      const reached = deferred();
      const recorded = deferred();
      activities.markAwaitingReview.mockImplementation(async () => {
        reached.resolve();
        await recorded.promise;
      });
      const { handle, outcome } = await start(activities, { skipTime: false });

      await probing.promise;
      expect(await attributes(handle)).toEqual({ JobStatus: 'running' });
      expect(await currentDetails(handle)).toBe('Processing');

      probed.resolve(VIDEO);
      await reached.promise;
      // Never ahead of Postgres: the write is still going.
      expect(await attributes(handle)).toEqual({
        JobStatus: 'running',
        HasVideo: true,
        SourceHeight: 240,
        SourceDurationSeconds: 1,
      });
      recorded.resolve();
      await vi.waitFor(
        async () =>
          expect(await attributes(handle)).toMatchObject({
            JobStatus: 'awaiting_review',
          }),
        { timeout: 10_000 },
      );
      expect(await currentDetails(handle)).toMatch(
        /^Waiting for review since \d{4}-\d\d-\d\d \d\d:\d\d UTC$/,
      );

      await handle.executeUpdate('submitReview', { args: [APPROVE] });
      await outcome;
      expect(await attributes(handle)).toEqual({
        JobStatus: 'succeeded',
        ReviewDecision: 'approve',
        HasVideo: true,
        SourceHeight: 240,
        SourceDurationSeconds: 1,
      });
      // Every call is labelled, in the web app's words.
      const labels = await summaries(handle);
      expect(labels).not.toContain('(none)');
      expect(labels).toEqual(
        expect.arrayContaining([
          STEP_LABELS.promote,
          STEP_LABELS.probe,
          'Thumbnail',
          'Preview',
          'HLS 360p',
          'HLS playlist',
          'Record skipped: HLS 720p, HLS 1080p',
          'Record succeeded',
        ]),
      );
    }, 60_000);

    it('indexes a rejection, and an audio file has no height', async () => {
      const activities = mockActivities({
        probeMedia: vi.fn(async () => AUDIO),
      });
      const { handle, outcome } = await startAndAwaitReview(activities);

      await handle.executeUpdate('submitReview', {
        args: [{ ...APPROVE, decision: 'reject', note: 'Too quiet' }],
      });
      await outcome;

      expect(await attributes(handle)).toEqual({
        JobStatus: 'rejected',
        ReviewDecision: 'reject',
        HasVideo: false,
        SourceDurationSeconds: 1,
      });
    }, 60_000);

    it('indexes the step that failed the job', async () => {
      const activities = mockActivities({
        createHlsRendition: vi.fn(async () => {
          throw ApplicationFailure.nonRetryable('Could not transcode');
        }),
      });
      const { handle, outcome } = await start(activities);
      await outcome;

      expect(await attributes(handle)).toMatchObject({
        JobStatus: 'failed',
        FailedStep: 'hls_360p',
      });
      expect(await summaries(handle)).toContain('Record failed: HLS 360p');
    }, 60_000);
  });

  // A real run of speech.mp4 waiting for review, captions included, recorded
  // on the code just before the workflow wrote each step's success
  // (ride-out-outages-and-fix-rate-limit-ips D4).
  it('replays a run started before step success writes', async () => {
    const history: unknown = JSON.parse(
      await readFile(
        new URL(
          './fixtures/process-job-before-step-success-writes-waiting.json',
          import.meta.url,
        ),
        'utf8',
      ),
    );

    await expect(
      Worker.runReplayHistory({ workflowBundle: bundle }, history),
    ).resolves.toBeUndefined();
  }, 60_000);

  // Histories of real runs of clip.mp4, recorded on the code just before
  // search attributes (add-workflow-search-attributes D4). A run can wait for
  // review across a deploy, so they must replay until none is left open.
  describe('runs started before search attributes', () => {
    it.each(['waiting', 'approved'])(
      'replays a run that was %s',
      async (n) => {
        const history: unknown = JSON.parse(
          await readFile(
            new URL(
              `./fixtures/process-job-before-search-attributes-${n}.json`,
              import.meta.url,
            ),
            'utf8',
          ),
        );

        await expect(
          Worker.runReplayHistory({ workflowBundle: bundle }, history),
        ).resolves.toBeUndefined();
      },
      60_000,
    );
  });
});
