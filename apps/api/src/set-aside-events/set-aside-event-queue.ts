import type { MoveStatus, SetAsideEvent } from '@repo/contracts/uploads';

/** Inject with `@Inject(SET_ASIDE_EVENT_QUEUE)`. */
export const SET_ASIDE_EVENT_QUEUE = Symbol('SET_ASIDE_EVENT_QUEUE');

/** The latest move of set-aside events back to the upload event queue. */
export interface EventMove {
  status: MoveStatus;
  movedCount: number;
}

/** Thrown by `startRedrive` while an earlier move is still running. */
export class MoveInProgressError extends Error {
  override readonly name = 'MoveInProgressError';
  constructor() {
    super('Set-aside events are already being moved back');
  }
}

/**
 * The upload events' dead-letter queue as the API sees it
 * (add-processing-pipeline design D11): look without taking, and move
 * everything back for handling.
 */
export interface SetAsideEventQueue {
  /** Approximate number of events set aside. */
  count(): Promise<number>;
  /** Up to `max` events, left in the queue. */
  peek(max: number): Promise<SetAsideEvent[]>;
  /** The latest move, or null if there never was one. */
  latestMove(): Promise<EventMove | null>;
  /** Moves every set-aside event back. Throws MoveInProgressError. */
  startRedrive(): Promise<void>;
}
