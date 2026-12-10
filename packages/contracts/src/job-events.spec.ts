import { describe, expect, it } from 'vitest';
import { JobChangedEventSchema } from './job-events.js';

const jobId = '0b9f3c1e-5a8d-4c2b-9e7f-1a2b3c4d5e6f';

describe('JobChangedEventSchema', () => {
  it.each([[['job']], [['steps']], [['job', 'steps']]])(
    'accepts a job id with parts %j',
    (parts) => {
      expect(JobChangedEventSchema.parse({ jobId, parts })).toEqual({
        jobId,
        parts,
      });
    },
  );

  it('rejects a malformed id', () => {
    expect(() =>
      JobChangedEventSchema.parse({ jobId: 'job-1', parts: ['job'] }),
    ).toThrow('Invalid UUID');
  });

  it('rejects a missing id', () => {
    expect(() => JobChangedEventSchema.parse({ parts: ['job'] })).toThrow(
      'Invalid input',
    );
  });

  it('rejects missing or empty parts', () => {
    expect(() => JobChangedEventSchema.parse({ jobId })).toThrow(
      'Invalid input',
    );
    expect(() => JobChangedEventSchema.parse({ jobId, parts: [] })).toThrow(
      'Too small',
    );
  });

  it('rejects unknown or duplicated parts', () => {
    expect(() =>
      JobChangedEventSchema.parse({ jobId, parts: ['progress'] }),
    ).toThrow('Invalid option');
    expect(() =>
      JobChangedEventSchema.parse({ jobId, parts: ['job', 'job'] }),
    ).toThrow('Duplicate parts');
  });
});
