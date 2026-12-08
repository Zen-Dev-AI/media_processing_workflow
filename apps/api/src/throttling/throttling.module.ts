import { type ExecutionContext, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { normalizeEmail } from '@repo/contracts/auth';
import type { EnvConfig } from '../config/env.schema.js';

export const ACCOUNT_ATTEMPTS_LIMIT = 5;
export const ACCOUNT_ATTEMPTS_WINDOW_MS = 15 * 60_000;
export const TOO_MANY_ATTEMPTS_MESSAGE = 'Too many attempts, try again later';
export const TOO_MANY_REQUESTS_MESSAGE = 'Too many requests, try again later';

const ACCOUNT_TRACKER_PREFIX = 'account:';

/** The normalized email a request body names, if any (sign-in, sign-up). */
function bodyEmail(context: ExecutionContext): string | undefined {
  const body: unknown = context.switchToHttp().getRequest().body;
  const email =
    typeof body === 'object' && body !== null && 'email' in body
      ? body.email
      : undefined;
  return typeof email === 'string' ? normalizeEmail(email) : undefined;
}

/**
 * Rate limits (add-authentication D8), checked by a global ThrottlerGuard:
 *
 * - `default`: THROTTLE_LIMIT requests per minute per IP, on every route.
 * - `account`: 5 requests per 15 minutes per email and IP, on requests whose
 *   body names an email (sign-in, sign-up), against password guessing.
 *
 * Counters are in process memory: right for one local API; a deployed stage
 * with several instances needs shared storage (design "Later: deployment").
 * A refused request gets 429 in the API's error format (AllExceptionsFilter).
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => ({
        throttlers: [
          {
            name: 'default',
            ttl: 60_000,
            limit: config.get('THROTTLE_LIMIT', { infer: true }),
          },
          {
            name: 'account',
            ttl: ACCOUNT_ATTEMPTS_WINDOW_MS,
            limit: ACCOUNT_ATTEMPTS_LIMIT,
            skipIf: (context) => bodyEmail(context) === undefined,
            getTracker: (req, context) =>
              `${ACCOUNT_TRACKER_PREFIX}${bodyEmail(context)}:${req.ip}`,
          },
        ],
        errorMessage: (_context, detail) =>
          detail.tracker.startsWith(ACCOUNT_TRACKER_PREFIX)
            ? TOO_MANY_ATTEMPTS_MESSAGE
            : TOO_MANY_REQUESTS_MESSAGE,
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class ThrottlingModule {}
