import { describe, expect, it } from 'vitest';
import { MOVE_REFETCH_INTERVAL_MS, setAsideRefetchInterval } from './ingestion';

describe('setAsideRefetchInterval', () => {
  it('polls every 5 s while a move is running', () => {
    expect(setAsideRefetchInterval('running')).toBe(MOVE_REFETCH_INTERVAL_MS);
  });

  it.each(['completed', 'failed', 'cancelled', undefined] as const)(
    'does not poll when the move is %s',
    (status) => {
      expect(setAsideRefetchInterval(status)).toBe(false);
    },
  );
});
