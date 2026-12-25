import {
  ApplicationFailure,
  type Client,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
  WorkflowUpdateRPCTimeoutOrCancelledError,
} from '@temporalio/client';
import { vi } from 'vitest';
import {
  JobReviewer,
  REVIEW_ACCEPT_DEADLINE_MS,
  REVIEW_RECORD_DEADLINE_MS,
  ReviewRefusedError,
  reviewUpdateId,
} from './job-reviewer.js';

describe('JobReviewer', () => {
  const jobId = '33333333-3333-4333-8333-333333333333';
  const review = {
    decision: 'approve' as const,
    note: null,
    reviewerId: '44444444-4444-4444-8444-444444444444',
  };
  const result = vi.fn();
  const startUpdate = vi.fn();
  const getHandle = vi.fn(() => ({ startUpdate }));
  const withDeadline = vi.fn(
    async (_deadline: number, fn: () => Promise<unknown>) => fn(),
  );
  const reviewer = new JobReviewer({
    workflow: { getHandle },
    connection: { withDeadline },
  } as unknown as Client);

  beforeEach(() => {
    vi.clearAllMocks();
    startUpdate.mockResolvedValue({ result });
    result.mockResolvedValue({ status: 'succeeded', note: null });
  });

  it('sends the submitReview Update to the job’s run, then waits for it to be recorded', async () => {
    const before = Date.now();

    expect(await reviewer.submit(jobId, review)).toBe('recorded');

    expect(getHandle).toHaveBeenCalledWith(jobId);
    expect(startUpdate).toHaveBeenCalledWith('submitReview', {
      args: [review],
      updateId: reviewUpdateId(review),
      waitForStage: 'ACCEPTED',
    });
    const [accept, record] = withDeadline.mock.calls.map(([d]) => d - before);
    expect(accept).toBeGreaterThanOrEqual(REVIEW_ACCEPT_DEADLINE_MS);
    expect(record).toBeGreaterThanOrEqual(REVIEW_RECORD_DEADLINE_MS);
    expect(record).toBeLessThan(REVIEW_ACCEPT_DEADLINE_MS);
  });

  it.each([
    [
      'it is not recorded in time',
      new WorkflowUpdateRPCTimeoutOrCancelledError('Deadline exceeded'),
    ],
    [
      'Temporal goes away meanwhile',
      new Error('14 UNAVAILABLE: Connection refused'),
    ],
  ])('says an accepted decision is accepted when %s', async (_label, err) => {
    result.mockRejectedValue(err);

    expect(await reviewer.submit(jobId, review)).toBe('accepted');
  });

  it('gives the same decision the same Update ID, and anything different another', () => {
    const id = reviewUpdateId(review);

    expect(reviewUpdateId({ ...review })).toBe(id);
    const others = [
      { ...review, decision: 'reject' as const },
      { ...review, note: 'Looks good' },
      { ...review, reviewerId: jobId },
    ].map(reviewUpdateId);
    expect(new Set([id, ...others]).size).toBe(4);
  });

  const refused = (type: string) =>
    new WorkflowUpdateFailedError(
      'Workflow Update failed',
      ApplicationFailure.create({ type, message: type }),
    );

  it.each([
    [
      'the workflow refuses: not awaiting review',
      refused('NotAwaitingReview'),
      'not-awaiting-review',
    ],
    [
      'the workflow refuses: note required',
      refused('NoteRequired'),
      'note-required',
    ],
    [
      'the run already completed',
      new WorkflowNotFoundError(
        'workflow execution already completed',
        jobId,
        undefined,
      ),
      'not-awaiting-review',
    ],
  ])('throws a refusal when %s', async (_label, err, reason) => {
    // Temporal reports a refused Update in its result, a closed run at once.
    (err instanceof WorkflowNotFoundError
      ? startUpdate
      : result
    ).mockRejectedValue(err);

    const thrown = await reviewer
      .submit(jobId, review)
      .catch((e: unknown) => e);

    expect(thrown).toBeInstanceOf(ReviewRefusedError);
    expect((thrown as ReviewRefusedError).reason).toBe(reason);
  });

  it.each([
    [
      'Temporal is unreachable',
      new Error('14 UNAVAILABLE: Connection refused'),
    ],
    [
      'nothing accepts it in time',
      new WorkflowUpdateRPCTimeoutOrCancelledError('Deadline exceeded'),
    ],
  ])('passes the error on when %s', async (_label, err) => {
    startUpdate.mockRejectedValue(err);

    await expect(reviewer.submit(jobId, review)).rejects.toBe(err);
  });

  it('passes the error on when the Update fails another way', async () => {
    const err = refused('SomethingElse');
    result.mockRejectedValue(err);

    await expect(reviewer.submit(jobId, review)).rejects.toBe(err);
  });
});
