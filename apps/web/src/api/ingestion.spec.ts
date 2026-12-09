import type { SetAsideEventsResponse } from '@repo/contracts/uploads';
import { describe, expect, it } from 'vitest';
import {
  MOVE_REFETCH_INTERVAL_MS,
  MOVE_START_WINDOW_MS,
  setAsideRefetchInterval,
} from './ingestion';

const listing = (
  count: number,
  move: SetAsideEventsResponse['move'],
): SetAsideEventsResponse => ({ count, events: [], move });

const NOW = 1_000_000;

describe('setAsideRefetchInterval', () => {
  it('polls every 5 s while a move is running', () => {
    expect(
      setAsideRefetchInterval(
        listing(3, { status: 'running', movedCount: 1 }),
        null,
        NOW,
      ),
    ).toBe(MOVE_REFETCH_INTERVAL_MS);
  });

  it.each(['completed', 'failed', 'cancelled'] as const)(
    'does not poll when the latest move is %s and none was just started',
    (status) => {
      expect(
        setAsideRefetchInterval(
          listing(3, { status, movedCount: 0 }),
          null,
          NOW,
        ),
      ).toBe(false);
    },
  );

  it('does not poll before the first answer or without any move', () => {
    expect(setAsideRefetchInterval(undefined, null, NOW)).toBe(false);
    expect(setAsideRefetchInterval(listing(0, null), null, NOW)).toBe(false);
  });

  it('polls for a minute after starting a move while events remain', () => {
    const old = listing(2, { status: 'completed', movedCount: 0 });

    expect(setAsideRefetchInterval(old, NOW - 1000, NOW)).toBe(
      MOVE_REFETCH_INTERVAL_MS,
    );
    expect(setAsideRefetchInterval(old, NOW - MOVE_START_WINDOW_MS, NOW)).toBe(
      false,
    );
    expect(
      setAsideRefetchInterval(
        listing(0, { status: 'completed', movedCount: 2 }),
        NOW - 1000,
        NOW,
      ),
    ).toBe(false);
  });
});
