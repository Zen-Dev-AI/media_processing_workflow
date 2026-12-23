import { describe, expect, it } from 'vitest';
import {
  isFinalJobStatus,
  JobDetailSchema,
  REVIEW_NOTE_MAX_LENGTH,
  ReviewRequestSchema,
  type JobDetail,
} from './jobs.js';
import { STEP_NAMES } from './steps.js';

const JOB_ID = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';
const NOW = '2026-12-08T10:00:00.000Z';

function jobDetail(): JobDetail {
  return {
    id: JOB_ID,
    status: 'awaiting_review',
    errorMessage: null,
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: NOW,
    completedAt: null,
    source: { filename: 'clip.mp4', sizeBytes: 1024, contentType: 'video/mp4' },
    metadata: null,
    review: null,
    steps: STEP_NAMES.map((name) => ({
      name,
      status: name === 'qc_review' ? 'running' : 'succeeded',
      attempt: 1,
      progress: name === 'preview' ? 100 : null,
      startedAt: NOW,
      completedAt: name === 'qc_review' ? null : NOW,
      errorMessage: null,
    })),
    outputs: {
      thumbnailUrl: 'https://media.example/thumbnail.jpg?sig=1',
      preview: {
        url: 'https://media.example/preview.mp4?sig=1',
        contentType: 'video/mp4',
      },
      hlsMasterPath: `/jobs/${JOB_ID}/hls/master.m3u8`,
      captions: {
        url: 'https://media.example/captions.vtt?sig=1',
        language: 'en-US',
      },
    },
  };
}

describe('JobDetailSchema', () => {
  it('accepts a job with its steps and outputs', () => {
    expect(JobDetailSchema.safeParse(jobDetail()).success).toBe(true);
  });

  it('accepts a job without steps or outputs', () => {
    const job = {
      ...jobDetail(),
      steps: [],
      outputs: {
        thumbnailUrl: null,
        preview: null,
        hlsMasterPath: null,
        captions: null,
      },
    };
    expect(JobDetailSchema.safeParse(job).success).toBe(true);
  });

  it.each([-1, 101, 50.5])('rejects progress %s', (progress) => {
    const job = jobDetail();
    job.steps[3] = { ...job.steps[3]!, progress };
    expect(JobDetailSchema.safeParse(job).success).toBe(false);
  });

  it('rejects an unknown step name', () => {
    const job = jobDetail();
    const steps = [...job.steps, { ...job.steps[0]!, name: 'upscale' }];
    expect(JobDetailSchema.safeParse({ ...job, steps }).success).toBe(false);
  });

  it('accepts a rejected job with its review', () => {
    const job = {
      ...jobDetail(),
      status: 'rejected',
      completedAt: NOW,
      review: {
        decision: 'reject',
        note: 'Audio out of sync',
        reviewedAt: NOW,
      },
    };
    expect(JobDetailSchema.safeParse(job).success).toBe(true);
  });
});

describe('ReviewRequestSchema', () => {
  it('accepts an approval without a note', () => {
    expect(ReviewRequestSchema.parse({ decision: 'approve' })).toEqual({
      decision: 'approve',
    });
  });

  it('accepts a rejection with a note, trimmed', () => {
    expect(
      ReviewRequestSchema.parse({
        decision: 'reject',
        note: '  Audio out of sync ',
      }),
    ).toEqual({ decision: 'reject', note: 'Audio out of sync' });
  });

  it.each([{}, { note: '   ' }])(
    'refuses a rejection without a note (%o)',
    (body) => {
      const result = ReviewRequestSchema.safeParse({
        decision: 'reject',
        ...body,
      });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(['note']);
    },
  );

  it('refuses a note longer than the limit', () => {
    const note = 'x'.repeat(REVIEW_NOTE_MAX_LENGTH + 1);
    expect(
      ReviewRequestSchema.safeParse({ decision: 'reject', note }).success,
    ).toBe(false);
  });

  it('refuses an unknown decision', () => {
    expect(ReviewRequestSchema.safeParse({ decision: 'maybe' }).success).toBe(
      false,
    );
  });
});

describe('isFinalJobStatus', () => {
  it.each([
    ['queued', false],
    ['running', false],
    ['awaiting_review', false],
    ['succeeded', true],
    ['rejected', true],
    ['failed', true],
  ] as const)('%s -> %s', (status, final) => {
    expect(isFinalJobStatus(status)).toBe(final);
  });
});
