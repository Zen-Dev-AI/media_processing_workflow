import {
  ApplicationFailure,
  type Client,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
} from '@temporalio/client';
import { vi } from 'vitest';
import {
  JobReviewer,
  REVIEW_DEADLINE_MS,
  ReviewRefusedError,
} from './job-reviewer.js';

describe('JobReviewer', () => {
  const jobId = '33333333-3333-4333-8333-333333333333';
  const review = {
    decision: 'approve' as const,
    note: null,
    reviewerId: '44444444-4444-4444-8444-444444444444',
  };
  const executeUpdate = vi.fn();
  const getHandle = vi.fn(() => ({ executeUpdate }));
  const withDeadline = vi.fn(
    async (_deadline: number, fn: () => Promise<unknown>) => fn(),
  );
  const reviewer = new JobReviewer({
    workflow: { getHandle },
    connection: { withDeadline },
  } as unknown as Client);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends the submitReview Update to the job’s run, with a deadline', async () => {
    executeUpdate.mockResolvedValue({ status: 'succeeded', note: null });
    const before = Date.now();

    await reviewer.submit(jobId, review);

    expect(getHandle).toHaveBeenCalledWith(jobId);
    expect(executeUpdate).toHaveBeenCalledWith('submitReview', {
      args: [review],
    });
    const [deadline] = withDeadline.mock.calls[0] as unknown as [number];
    expect(deadline).toBeGreaterThanOrEqual(before + REVIEW_DEADLINE_MS);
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
    executeUpdate.mockRejectedValue(err);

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
    ['the Update fails another way', refused('SomethingElse')],
  ])('passes the error on when %s', async (_label, err) => {
    executeUpdate.mockRejectedValue(err);

    await expect(reviewer.submit(jobId, review)).rejects.toBe(err);
  });
});
