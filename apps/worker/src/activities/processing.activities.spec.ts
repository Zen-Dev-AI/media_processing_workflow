import { ApplicationFailure } from '@temporalio/common';
import { vi } from 'vitest';
import {
  ProcessingActivities,
  SIMULATED_FAILURE_MESSAGE,
  SIMULATED_FAILURE_TYPE,
  SIMULATED_PROCESSING_MS,
} from './processing.activities.js';

describe('ProcessingActivities.simulateProcessing', () => {
  const activities = new ProcessingActivities();

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves after the simulated delay for scenario "succeed"', async () => {
    let settled = false;
    const result = activities.simulateProcessing('succeed').then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(SIMULATED_PROCESSING_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(settled).toBe(true);
  });

  it('throws a retryable ApplicationFailure for scenario "fail"', async () => {
    // Capture the rejection before advancing timers so it is never unhandled.
    const caught = activities.simulateProcessing('fail').then(
      () => undefined,
      (err: unknown) => err,
    );

    await vi.advanceTimersByTimeAsync(SIMULATED_PROCESSING_MS);
    const err = await caught;

    expect(err).toBeInstanceOf(ApplicationFailure);
    expect(err).toMatchObject({
      message: SIMULATED_FAILURE_MESSAGE,
      type: SIMULATED_FAILURE_TYPE,
      nonRetryable: false,
    });
  });
});
