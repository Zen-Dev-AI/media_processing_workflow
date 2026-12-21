import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';
import type { EnvConfig } from '../config/env.schema.js';

/**
 * The token endpoints, under the API's route prefix: the only paths the
 * browser sends the cookie to (add-staging-stage D8).
 */
export function refreshCookiePath(basePath: string): string {
  return basePath === '' ? '/auth/token' : `/${basePath}/auth/token`;
}

const UNIT_SECONDS = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 };

/** `15m` -> 900. The env schema has already checked the format. */
export function durationToSeconds(duration: string): number {
  const match = /^(\d+)(ms|s|m|h|d|w)$/.exec(duration);
  if (!match) {
    throw new Error(`Invalid duration: ${duration}`);
  }
  const [, amount, unit] = match as unknown as [
    string,
    string,
    keyof typeof UNIT_SECONDS,
  ];
  return Math.floor(Number(amount) * UNIT_SECONDS[unit]);
}

/**
 * The refresh token cookie (add-authentication D4): HttpOnly, Secure,
 * SameSite=Strict, sent only to `[/<API_BASE_PATH>]/auth/token/*`, kept for
 * REFRESH_TOKEN_TTL.
 *
 * The `__Secure-` prefix makes browsers refuse the cookie unless it was set
 * over HTTPS (or localhost) with `Secure`. With COOKIE_SECURE=false the
 * prefix would make browsers drop it, so the name loses the prefix too.
 */
@Injectable()
export class RefreshCookie {
  readonly name: string;
  private readonly options: CookieOptions;
  private readonly maxAgeMs: number;

  constructor(config: ConfigService<EnvConfig, true>) {
    const secure = config.get('COOKIE_SECURE', { infer: true });
    this.name = secure ? '__Secure-media-refresh' : 'media-refresh';
    this.options = {
      httpOnly: true,
      secure,
      sameSite: 'strict',
      path: refreshCookiePath(config.get('API_BASE_PATH', { infer: true })),
    };
    this.maxAgeMs =
      durationToSeconds(config.get('REFRESH_TOKEN_TTL', { infer: true })) *
      1000;
  }

  read(request: Request): string | undefined {
    const value: unknown = request.cookies?.[this.name];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  set(response: Response, refreshToken: string): void {
    response.cookie(this.name, refreshToken, {
      ...this.options,
      maxAge: this.maxAgeMs,
    });
  }

  clear(response: Response): void {
    response.clearCookie(this.name, this.options);
  }
}
