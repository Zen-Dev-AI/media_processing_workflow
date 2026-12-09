import { CurrentSession, type JwtClaims } from '@nestjs/authentication';
import {
  Controller,
  Get,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { JobEventStreams } from './job-event-streams.js';

export const TOO_MANY_STREAMS_MESSAGE =
  'Too many open event streams, try again later';

/**
 * GET /job-events: a server-sent event stream of job changes
 * (add-live-job-updates design D4). Signed-in only, through the global
 * authentication guard. The response is written by hand rather than with
 * `@Sse()`: the limit must answer 503 before any stream headers, the
 * heartbeat is an SSE comment, and the stream ends at the token's expiry.
 */
@Controller('job-events')
export class JobEventsController {
  constructor(private readonly streams: JobEventStreams) {}

  @Get()
  stream(
    @CurrentSession() claims: JwtClaims,
    @Req() req: Request,
    @Res() res: Response,
  ): void {
    if (!this.streams.hasRoom()) {
      throw new ServiceUnavailableException(TOO_MANY_STREAMS_MESSAGE);
    }

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Asks proxies (nginx and similar) not to buffer the stream.
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    // The guard verified `exp`; a token without one ends the stream at once.
    const expiresAt = (claims.exp ?? 0) * 1000;
    const close = this.streams.open(
      { write: (chunk) => res.write(chunk), end: () => res.end() },
      expiresAt,
    );
    req.on('close', close);
  }
}
