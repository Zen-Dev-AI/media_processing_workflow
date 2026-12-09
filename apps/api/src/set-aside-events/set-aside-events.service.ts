import { ConflictException, Inject, Injectable } from '@nestjs/common';
import {
  SET_ASIDE_EVENTS_LIST_MAX,
  type SetAsideEventsResponse,
} from '@repo/contracts/uploads';
import {
  MoveInProgressError,
  SET_ASIDE_EVENT_QUEUE,
  type SetAsideEventQueue,
} from './set-aside-event-queue.js';

@Injectable()
export class SetAsideEventsService {
  constructor(
    @Inject(SET_ASIDE_EVENT_QUEUE) private readonly queue: SetAsideEventQueue,
  ) {}

  async list(): Promise<SetAsideEventsResponse> {
    const [count, move] = await Promise.all([
      this.queue.count(),
      this.queue.latestMove(),
    ]);
    const events =
      count > 0
        ? await this.queue.peek(Math.min(count, SET_ASIDE_EVENTS_LIST_MAX))
        : [];
    return { count, events, move };
  }

  async redrive(): Promise<void> {
    try {
      await this.queue.startRedrive();
    } catch (err) {
      if (err instanceof MoveInProgressError) {
        throw new ConflictException(err.message);
      }
      throw err;
    }
  }
}
