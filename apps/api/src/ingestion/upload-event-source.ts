import type { HandleResult } from './ingestion.service.js';

/** Inject with `@Inject(UPLOAD_EVENT_SOURCE)`. */
export const UPLOAD_EVENT_SOURCE = Symbol('UPLOAD_EVENT_SOURCE');

/**
 * Handles one event message. `receiveCount` counts deliveries of this
 * message, this one included. Throwing counts as `retry`.
 */
export type UploadEventHandler = (
  body: string,
  receiveCount: number,
) => Promise<HandleResult>;

/**
 * Where upload-finished events come from (design D3, D6). SQS is the only
 * implementation, locally (LocalStack) and on AWS.
 */
export interface UploadEventSource {
  /** Starts delivering events to `handler` in the background. */
  start(handler: UploadEventHandler): void;
  /** Stops receiving and waits for the message in progress to finish. */
  stop(): Promise<void>;
}
