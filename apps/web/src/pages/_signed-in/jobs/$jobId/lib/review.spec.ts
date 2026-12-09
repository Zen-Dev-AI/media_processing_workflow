import { REVIEW_NOTE_MAX_LENGTH } from '@repo/contracts/jobs';
import { describe, expect, it } from 'vitest';
import { checkReview } from './review';

describe('checkReview', () => {
  it('approves without a note', () => {
    expect(checkReview('approve', '')).toEqual({
      ok: true,
      request: { decision: 'approve' },
    });
  });

  it('rejects with a trimmed note', () => {
    expect(checkReview('reject', '  Audio out of sync ')).toEqual({
      ok: true,
      request: { decision: 'reject', note: 'Audio out of sync' },
    });
  });

  it.each([
    ['no note', ''],
    ['a blank note', '   '],
  ])('refuses a rejection with %s', (_label, note) => {
    expect(checkReview('reject', note)).toEqual({
      ok: false,
      message: 'A note is required to reject',
    });
  });

  it('refuses a note over the limit', () => {
    const result = checkReview(
      'reject',
      'x'.repeat(REVIEW_NOTE_MAX_LENGTH + 1),
    );

    expect(result.ok).toBe(false);
  });
});
