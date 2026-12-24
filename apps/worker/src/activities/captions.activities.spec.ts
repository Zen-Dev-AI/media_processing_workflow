import type { ConfigService } from '@nestjs/config';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { MockActivityEnvironment } from '@temporalio/testing';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { StepRecorder } from '../steps/step-recorder.js';
import type { MediaStorage } from '../storage/media-storage.js';
import type {
  SpeechTranscriber,
  Transcription,
} from '../transcribe/speech-transcriber.js';
import type { StepActivityOptions } from './activities.js';
import {
  CAPTIONS_START_FAILED_MESSAGE,
  CAPTIONS_STORE_FAILED_MESSAGE,
  CaptionsActivities,
} from './captions.activities.js';
import { getJob, getSteps, insertJob, insertSteps } from './job.factory.js';

// Real SQL on PGlite; the transcriber and storage are fakes.
let testDb: TestDb;
let jobId: string;
let name: string;

beforeAll(async () => {
  testDb = await createTestDb();
});

afterAll(async () => {
  await testDb.close();
});

beforeEach(async () => {
  await testDb.reset();
  jobId = (await insertJob(testDb.db, 'running')).id;
  await insertSteps(testDb.db, jobId);
  name = `MediaIngestion-dev-captions-${jobId}`;
});

const COMPLETED: Transcription = {
  status: 'completed',
  subtitleKey: 'jobs/x/analysis/transcribe/x.vtt',
  language: 'en-US',
};

function setup(enabled = true, attempt = 1) {
  const transcriber = {
    start: vi.fn(async () => {}),
    describe: vi.fn(async (): Promise<Transcription | null> => COMPLETED),
    delete: vi.fn(async () => {}),
  } satisfies SpeechTranscriber;
  const storeCaptions = vi.fn(async () => {});
  const settings: Record<string, unknown> = {
    CAPTIONS_ENABLED: enabled,
    ANALYSIS_JOB_PREFIX: 'MediaIngestion-dev',
  };
  const activities = new CaptionsActivities(
    transcriber,
    { storeCaptions } as unknown as MediaStorage,
    new StepRecorder(testDb.db),
    testDb.db,
    { get: (key: string) => settings[key] } as unknown as ConfigService<
      EnvConfig,
      true
    >,
  );
  const env = new MockActivityEnvironment({ attempt });
  return {
    transcriber,
    storeCaptions,
    start: () => env.run(activities.startCaptions.bind(activities), jobId),
    check: () => env.run(activities.checkCaptions.bind(activities), name),
    finish: (options?: StepActivityOptions) =>
      env.run(activities.finishCaptions.bind(activities), jobId, name, options),
    remove: () => env.run(activities.removeCaptionsJob.bind(activities), name),
  };
}

const step = async () =>
  (await getSteps(testDb.db, jobId)).find((s) => s.name === 'captions')!;

describe('startCaptions', () => {
  it("transcribes the preview under the stage's name, and leaves the step running", async () => {
    const { start, transcriber } = setup();

    expect(await start()).toEqual({
      disabled: false,
      providerJobId: name,
      attempt: 1,
      startedAt: expect.any(String),
    });

    expect(transcriber.start).toHaveBeenCalledWith({
      name,
      inputKey: `jobs/${jobId}/outputs/preview.mp4`,
      outputPrefix: `jobs/${jobId}/analysis/transcribe/`,
    });
    expect(await step()).toMatchObject({ status: 'running', attempt: 1 });
  });

  it('starts nothing with captions off, and leaves the step to be skipped', async () => {
    const { start, transcriber } = setup(false);

    expect(await start()).toEqual({ disabled: true });

    expect(transcriber.start).not.toHaveBeenCalled();
    expect(await step()).toMatchObject({ status: 'pending' });
  });

  it('records a short error, without what AWS said', async () => {
    const { start, transcriber } = setup(true, 2);
    transcriber.start.mockRejectedValue(new Error('role X on bucket Y'));

    await expect(start()).rejects.toThrow(CAPTIONS_START_FAILED_MESSAGE);

    expect(await step()).toMatchObject({
      status: 'running',
      attempt: 2,
      errorMessage: CAPTIONS_START_FAILED_MESSAGE,
    });
  });
});

describe('checkCaptions', () => {
  it.each([
    [{ status: 'running' }, { status: 'running' }],
    [COMPLETED, { status: 'completed' }],
    [
      { status: 'failed', failureReason: 'No audio' },
      { status: 'failed', failureReason: 'No audio' },
    ],
    [null, { status: 'failed', failureReason: 'The transcription is gone' }],
  ] as const)('answers %j as %j', async (job, expected) => {
    const { check, transcriber } = setup();
    transcriber.describe.mockResolvedValue(job);

    expect(await check()).toEqual(expected);
  });
});

describe('finishCaptions', () => {
  it('stores the captions and language, then removes the service job', async () => {
    const { start, finish, transcriber, storeCaptions } = setup();
    await start();

    await finish();

    expect(storeCaptions).toHaveBeenCalledWith(
      jobId,
      'jobs/x/analysis/transcribe/x.vtt',
    );
    expect((await getJob(testDb.db, jobId))?.captionsLanguage).toBe('en-US');
    expect(await step()).toMatchObject({ status: 'succeeded' });
    expect(transcriber.delete).toHaveBeenCalledWith(name);
  });

  it('leaves the language, success and clean-up to the workflow when told to', async () => {
    const { start, finish, remove, transcriber } = setup();
    await start();
    const byWorkflow = { workflowRecordsSuccess: true } as const;

    expect(await finish(byWorkflow)).toEqual({ language: 'en-US' });
    // Repeatable: the service job is still there.
    expect(await finish(byWorkflow)).toEqual({ language: 'en-US' });

    expect(transcriber.delete).not.toHaveBeenCalled();
    expect((await getJob(testDb.db, jobId))?.captionsLanguage).toBeNull();
    expect(await step()).toMatchObject({ status: 'running' });

    transcriber.delete.mockRejectedValue(new Error('throttled'));
    await expect(remove()).resolves.toBeUndefined();
    expect(transcriber.delete).toHaveBeenCalledWith(name);
  });

  it('can be repeated after the service job was removed', async () => {
    const { start, finish, transcriber, storeCaptions } = setup();
    await start();
    await finish();
    transcriber.describe.mockResolvedValue(null);

    await expect(finish()).resolves.toBeUndefined();

    expect(storeCaptions).toHaveBeenCalledTimes(1);
  });

  it('fails when the service job is gone and nothing was stored', async () => {
    const { start, finish, transcriber } = setup();
    await start();
    transcriber.describe.mockResolvedValue(null);

    await expect(finish()).rejects.toThrow(CAPTIONS_STORE_FAILED_MESSAGE);

    expect(await step()).toMatchObject({ status: 'running' });
  });

  it('succeeds even if the service job cannot be removed', async () => {
    const { start, finish, transcriber } = setup();
    transcriber.delete.mockRejectedValue(new Error('throttled'));
    await start();

    await finish();

    expect(await step()).toMatchObject({ status: 'succeeded' });
  });
});
