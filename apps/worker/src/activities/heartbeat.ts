import type { Context } from '@temporalio/activity';

/** Heartbeats at most this often, however fast the work advances. */
export const HEARTBEAT_INTERVAL_MS = 1_000;

/**
 * The heartbeat of a long step: one for its download, transcode and upload.
 * Call it whenever the work has advanced (bytes moved, FFmpeg's position
 * moved), never on a timer, so that a step that stalls stops heartbeating
 * and times out (harden-media-inputs-and-heartbeats D3). Each heartbeat
 * carries the last percentage given.
 */
export function progressHeartbeat(
  ctx: Pick<Context, 'heartbeat'>,
): (percent?: number | null) => void {
  let lastSent = 0;
  let lastPercent: number | undefined;
  return (percent) => {
    lastPercent = percent ?? lastPercent;
    const now = Date.now();
    if (now - lastSent >= HEARTBEAT_INTERVAL_MS || percent === 100) {
      lastSent = now;
      ctx.heartbeat(lastPercent);
    }
  };
}
