import { reviewRefusal } from './review-gate.js';

const OPEN = { awaitingReview: true, decided: false };

describe('reviewRefusal', () => {
  it.each([
    { decision: 'approve', note: null },
    { decision: 'approve', note: 'Looks good' },
    { decision: 'reject', note: 'Audio out of sync' },
  ] as const)('accepts %j while awaiting review', (review) => {
    expect(reviewRefusal(OPEN, review)).toBeUndefined();
  });

  it.each([null, '', '   '])('refuses a rejection with note %j', (note) => {
    expect(reviewRefusal(OPEN, { decision: 'reject', note })).toMatchObject({
      type: 'NoteRequired',
      message: 'A note is required to reject',
    });
  });

  it.each([
    ['before the outputs are ready', { awaitingReview: false, decided: false }],
    ['after a decision', { awaitingReview: true, decided: true }],
  ])('refuses any decision %s', (_when, gate) => {
    for (const review of [
      { decision: 'approve', note: null },
      { decision: 'reject', note: null },
    ] as const) {
      expect(reviewRefusal(gate, review)).toMatchObject({
        type: 'NotAwaitingReview',
        message: 'The job is not awaiting review',
      });
    }
  });
});
