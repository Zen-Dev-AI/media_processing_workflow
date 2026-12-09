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

function setup() {
  const storage = {
    promoteSource: vi.fn(async () => {}),
    createReadUrl: vi.fn(async () => READ_URL),
    putOutputFile: vi.fn(async () => {}),
    putOutputText: vi.fn(async () => {}),
    putHlsRendition: vi.fn(async () => {}),
  } satisfies MediaStorage;
  const probe = { probe: vi.fn(async () => METADATA) } satisfies MediaProbe;
  return { storage, probe, activities: new MediaActivities(storage, probe) };
}

describe('MediaActivities', () => {
  it('promoteSource promotes the job’s upload', async () => {
    const { storage, activities } = setup();

    await activities.promoteSource(JOB_ID);

    expect(storage.promoteSource).toHaveBeenCalledWith(JOB_ID);
  });

  it('promoteSource fails SourceMissing without retries', async () => {
    const { storage, activities } = setup();
    storage.promoteSource.mockRejectedValue(new SourceMissingError());

    const err = await activities.promoteSource(JOB_ID).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err).toMatchObject({
      type: 'SourceMissing',
      message: SOURCE_MISSING_MESSAGE,
      nonRetryable: true,
    });
  });

  it('promoteSource passes other errors through to be retried', async () => {
    const { storage, activities } = setup();
    const outage = new Error('connect ECONNREFUSED');
    storage.promoteSource.mockRejectedValue(outage);

    await expect(activities.promoteSource(JOB_ID)).rejects.toBe(outage);
  });

  it('probeMedia probes a signed URL for the job’s source and returns the metadata', async () => {
    const { storage, probe, activities } = setup();

    await expect(activities.probeMedia(JOB_ID)).resolves.toEqual(METADATA);

    expect(storage.createReadUrl).toHaveBeenCalledWith(JOB_ID);
    expect(probe.probe).toHaveBeenCalledWith(READ_URL);
  });

  it('probeMedia fails UnsupportedMedia without retries', async () => {
    const { probe, activities } = setup();
    probe.probe.mockRejectedValue(new UnsupportedMediaError());

    const err = await activities.probeMedia(JOB_ID).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err).toMatchObject({
      type: 'UnsupportedMedia',
      message: UNSUPPORTED_MEDIA_MESSAGE,
      nonRetryable: true,
    });
  });

  it('probeMedia passes other errors through to be retried', async () => {
    const { probe, activities } = setup();
    const timeout = new Error('ffprobe timed out after 60 s');
    probe.probe.mockRejectedValue(timeout);

    await expect(activities.probeMedia(JOB_ID)).rejects.toBe(timeout);
  });
});
