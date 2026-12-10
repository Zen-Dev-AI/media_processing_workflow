import type { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jobKeys } from '~/api/jobs';
import { createJobInvalidator } from './job-invalidator';

const A = '0b9f3c1e-5a8d-4c2b-9e7f-1a2b3c4d5e6f';
const B = '1c8e2d3f-6b9a-4d1c-8f7e-2b3c4d5e6f7a';

function setup() {
  const invalidateQueries = vi.fn<QueryClient['invalidateQueries']>(
    async () => {},
  );
  const invalidator = createJobInvalidator({ invalidateQueries });
  const keys = () =>
    invalidateQueries.mock.calls.map((call) => call[0]?.queryKey);
  return { invalidator, invalidateQueries, keys };
}

describe('createJobInvalidator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refetches the list and the job's page 250 ms after a change", () => {
    const { invalidator, invalidateQueries, keys } = setup();

    invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['job'] });
    vi.advanceTimersByTime(249);
    expect(invalidateQueries).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(keys()).toEqual([jobKeys.list(), jobKeys.detail(A)]);
    // The default cancelRefetch: a fetch already running may predate the change.
    expect(invalidateQueries.mock.calls[0]).toHaveLength(1);
  });

  it("refetches only the job's page for a steps-only change", () => {
    const { invalidator, keys } = setup();

    invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['steps'] });
    invalidator.onEvent({ type: 'job-changed', jobId: B, parts: ['steps'] });
    vi.advanceTimersByTime(250);

    expect(keys()).toEqual([jobKeys.detail(A), jobKeys.detail(B)]);
  });

  it('refetches the list once any change in the batch is to a job itself', () => {
    const { invalidator, keys } = setup();

    invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['steps'] });
    invalidator.onEvent({ type: 'job-changed', jobId: B, parts: ['job'] });
    vi.advanceTimersByTime(250);

    expect(keys()).toEqual([
      jobKeys.list(),
      jobKeys.detail(A),
      jobKeys.detail(B),
    ]);
  });

  it('batches a burst into one refetch per job', () => {
    const { invalidator, keys } = setup();

    for (let i = 0; i < 5; i++) {
      invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['job'] });
      invalidator.onEvent({ type: 'job-changed', jobId: B, parts: ['job'] });
    }
    vi.advanceTimersByTime(250);

    expect(keys()).toEqual([
      jobKeys.list(),
      jobKeys.detail(A),
      jobKeys.detail(B),
    ]);
  });

  it('refetches every job query on resync', () => {
    const { invalidator, keys } = setup();

    invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['job'] });
    invalidator.onEvent({ type: 'resync' });
    vi.advanceTimersByTime(250);

    expect(keys()).toEqual([jobKeys.all]);
  });

  it('starts a new batch after flushing', async () => {
    const { invalidator, keys } = setup();

    invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['job'] });
    await vi.advanceTimersByTimeAsync(250);
    invalidator.onEvent({ type: 'job-changed', jobId: B, parts: ['job'] });
    await vi.advanceTimersByTimeAsync(250);

    expect(keys()).toEqual([
      jobKeys.list(),
      jobKeys.detail(A),
      jobKeys.list(),
      jobKeys.detail(B),
    ]);
  });

  it('waits for running refetches, then refetches what changed meanwhile', async () => {
    const running: (() => void)[] = [];
    const invalidateQueries = vi.fn<QueryClient['invalidateQueries']>(
      () =>
        new Promise<void>((resolve) => {
          running.push(resolve);
        }),
    );
    const invalidator = createJobInvalidator({ invalidateQueries });

    invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['job'] });
    await vi.advanceTimersByTimeAsync(250);
    expect(invalidateQueries).toHaveBeenCalledTimes(2);

    invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['job'] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(invalidateQueries).toHaveBeenCalledTimes(2);

    for (const finish of running) finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(invalidateQueries).toHaveBeenCalledTimes(4);
    expect(invalidateQueries.mock.calls[3]![0]?.queryKey).toEqual(
      jobKeys.detail(A),
    );
  });

  it('drops a pending batch when disposed', () => {
    const { invalidator, invalidateQueries } = setup();

    invalidator.onEvent({ type: 'job-changed', jobId: A, parts: ['job'] });
    invalidator.dispose();
    vi.advanceTimersByTime(1_000);

    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});
