import type { MediaMetadata } from '@repo/contracts/uploads';
import { ApplicationFailure } from '@temporalio/common';
import { vi } from 'vitest';
import {
  type MediaProbe,
  UNSUPPORTED_MEDIA_MESSAGE,
  UnsupportedMediaError,
} from '../probe/media-probe.js';
import {
  type MediaStorage,
  SOURCE_MISSING_MESSAGE,
  SourceMissingError,
} from '../storage/media-storage.js';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { MockActivityEnvironment } from '@temporalio/testing';
import { StepRecorder } from '../steps/step-recorder.js';
import { getJob, getSteps, insertJob, insertSteps } from './job.factory.js';
import type { StepActivityOptions } from './activities.js';
import { MediaActivities } from './media.activities.js';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';
const READ_URL = 'http://localhost:4566/media/jobs/x/source?X-Amz-Signature=s';

const METADATA: MediaMetadata = {
  container: {
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    durationSeconds: 1,
    bitRate: 84832,
  },
  video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
  audio: { codec: 'aac', channels: 1, sampleRate: 44100 },
};

// Real SQL on PGlite for the step records and metadata; each call runs in a
// mocked activity context (attempt 1).
let testDb: TestDb;
let jobId: string;

beforeAll(async () => {
  testDb = await createTestDb();
});

afterAll(async () => {
  await testDb.close();
});

beforeEach(async () => {
  await testDb.reset();
  const job = await insertJob(testDb.db, 'running', { id: JOB_ID });
  await insertSteps(testDb.db, job.id);
  jobId = job.id;
});

function setup() {
  const storage = {
    promoteSource: vi.fn(async () => {}),
    createReadUrl: vi.fn(async () => READ_URL),
    downloadSource: vi.fn(async () => {}),
    putOutputFile: vi.fn(async () => {}),
    putOutputText: vi.fn(async () => {}),
    putHlsRendition: vi.fn(async () => {}),
    storeCaptions: vi.fn(async () => {}),
  } satisfies MediaStorage;
  const probe = { probe: vi.fn(async () => METADATA) } satisfies MediaProbe;
  const activities = new MediaActivities(
    storage,
    probe,
    new StepRecorder(testDb.db),
    testDb.db,
  );
  const env = new MockActivityEnvironment({ attempt: 1 });
  return {
    storage,
    probe,
    promoteSource: (id: string) =>
      env.run(activities.promoteSource.bind(activities), id),
    probeMedia: (id: string, options?: StepActivityOptions) =>
      env.run(activities.probeMedia.bind(activities), id, options),
  };
}

async function step(name: string) {
  return (await getSteps(testDb.db, jobId)).find((s) => s.name === name)!;
}

describe('MediaActivities', () => {
  it('promoteSource promotes the job’s upload', async () => {
    const { storage, promoteSource } = setup();

    await promoteSource(JOB_ID);

    expect(storage.promoteSource).toHaveBeenCalledWith(JOB_ID);
  });

  it('promoteSource fails SourceMissing without retries', async () => {
    const { storage, promoteSource } = setup();
    storage.promoteSource.mockRejectedValue(new SourceMissingError());

    const err = await promoteSource(JOB_ID).catch((e: unknown) => e);

    expect(await step('promote')).toMatchObject({
      status: 'running',
      errorMessage: SOURCE_MISSING_MESSAGE,
    });
    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err).toMatchObject({
      type: 'SourceMissing',
      message: SOURCE_MISSING_MESSAGE,
      nonRetryable: true,
    });
  });

  it('promoteSource passes other errors through to be retried', async () => {
    const { storage, promoteSource } = setup();
    const outage = new Error('connect ECONNREFUSED');
    storage.promoteSource.mockRejectedValue(outage);

    await expect(promoteSource(JOB_ID)).rejects.toBe(outage);
  });

  it('probeMedia probes a signed URL for the job’s source and returns the metadata', async () => {
    const { storage, probe, probeMedia } = setup();

    await expect(probeMedia(JOB_ID)).resolves.toEqual(METADATA);

    expect(storage.createReadUrl).toHaveBeenCalledWith(JOB_ID);
    expect(probe.probe).toHaveBeenCalledWith(READ_URL);
  });

  it('promoteSource records the promote step', async () => {
    const { promoteSource } = setup();

    await promoteSource(JOB_ID);

    expect(await step('promote')).toMatchObject({
      status: 'succeeded',
      attempt: 1,
    });
  });

  it('probeMedia stores the metadata on the job and records the probe step', async () => {
    const { probeMedia } = setup();

    await probeMedia(JOB_ID);

    expect((await getJob(testDb.db, JOB_ID)).mediaMetadata).toEqual(METADATA);
    expect(await step('probe')).toMatchObject({
      status: 'succeeded',
      attempt: 1,
    });
  });

  it('probeMedia leaves the metadata and success to the workflow when told to', async () => {
    const { probeMedia } = setup();

    const probed = await probeMedia(JOB_ID, { workflowRecordsSuccess: true });

    expect(probed).toEqual({
      ...METADATA,
      stepAttempt: { attempt: 1, startedAt: expect.any(String) },
    });
    expect((await getJob(testDb.db, JOB_ID)).mediaMetadata).toBeNull();
    expect(await step('probe')).toMatchObject({ status: 'running' });
  });

  it('probeMedia does not store metadata on a final job', async () => {
    const { probeMedia } = setup();
    await testDb.reset();
    await insertJob(testDb.db, 'failed', { id: JOB_ID });

    await probeMedia(JOB_ID);

    expect((await getJob(testDb.db, JOB_ID)).mediaMetadata).toBeNull();
  });

  it('probeMedia fails UnsupportedMedia without retries', async () => {
    const { probe, probeMedia } = setup();
    probe.probe.mockRejectedValue(new UnsupportedMediaError());

    const err = await probeMedia(JOB_ID).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err).toMatchObject({
      type: 'UnsupportedMedia',
      message: UNSUPPORTED_MEDIA_MESSAGE,
      nonRetryable: true,
    });
  });

  it('probeMedia passes other errors through to be retried', async () => {
    const { probe, probeMedia } = setup();
    const timeout = new Error('ffprobe timed out after 60 s');
    probe.probe.mockRejectedValue(timeout);

    await expect(probeMedia(JOB_ID)).rejects.toBe(timeout);
  });
});
