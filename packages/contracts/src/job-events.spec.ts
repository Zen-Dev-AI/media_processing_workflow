import { describe, expect, it } from 'vitest';
import { JobChangedEventSchema } from './job-events.js';

describe('JobChangedEventSchema', () => {
  it('accepts a job id', () => {
    const jobId = '0b9f3c1e-5a8d-4c2b-9e7f-1a2b3c4d5e6f';
    expect(JobChangedEventSchema.parse({ jobId })).toEqual({ jobId });
  });

  it('rejects a malformed id', () => {
    expect(() => JobChangedEventSchema.parse({ jobId: 'job-1' })).toThrow(
      'Invalid UUID',
    );
  });

  it('rejects a missing id', () => {
    expect(() => JobChangedEventSchema.parse({})).toThrow('Invalid input');
  });
});
