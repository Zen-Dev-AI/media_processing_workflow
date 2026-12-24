import { randomUUID } from 'node:crypto';
import { PasswordHasher } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { ApiErrorResponseSchema } from '@repo/contracts/errors';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { HealthController } from '../health/health.controller.js';
import {
  TOO_MANY_ATTEMPTS_MESSAGE,
  TOO_MANY_REQUESTS_MESSAGE,
} from '../throttling/throttling.module.js';
import { createAuthTestApp } from './auth-test-app.factory.js';
import { UsersRepository } from './users.repository.js';

const PASSWORD = 'correct horse battery';
const WEB_ORIGIN = 'http://localhost:3000'; // CORS_ORIGIN's default

// specs/authentication: "Sign-in attempts are rate-limited" and "Cross-site
// requests are refused" (design D5, D8), over real HTTP with the real setup
// from main.ts (applyHttpSecurity) and the app's throttling module.
describe('HTTP protections', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  /** An account made directly, so no request counts against its limit. */
  async function account(): Promise<string> {
    const email = `ada-${randomUUID()}@example.com`;
    const hash = await app.get(PasswordHasher).hash(PASSWORD);
    await app.get(UsersRepository).create(email, hash);
    return email;
  }

  const post = (path: string, body?: unknown, headers = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const signIn = (email: string, password = PASSWORD, headers = {}) =>
    post('/auth/token', { email, password }, headers);

  describe('sign-in rate limit', () => {
    it('refuses the sixth attempt for one email, even with the right password', async () => {
      const email = await account();
      for (let attempt = 1; attempt <= 5; attempt++) {
        const res = await signIn(email, 'wrong password');
        expect(res.status, `attempt ${attempt}`).toBe(401);
      }

      const sixth = await signIn(email);
      expect(sixth.status).toBe(429);
      const body = ApiErrorResponseSchema.parse(await sixth.json());
      expect(body).toMatchObject({
        statusCode: 429,
        message: TOO_MANY_ATTEMPTS_MESSAGE,
      });
    });

    it('counts the email normalized, so case and spaces do not reset it', async () => {
      const email = await account();
      for (let attempt = 0; attempt < 5; attempt++) {
        await signIn(email, 'wrong password');
      }
      expect((await signIn(` ${email.toUpperCase()} `)).status).toBe(429);
    });

    it('leaves other emails alone', async () => {
      const limited = await account();
      for (let attempt = 0; attempt < 6; attempt++) {
        await signIn(limited, 'wrong password');
      }
      expect((await signIn(limited)).status).toBe(429);

      expect((await signIn(await account())).status).toBe(200);
    });

    it('counts sign-up attempts too', async () => {
      const email = `new-${randomUUID()}@example.com`;
      for (let attempt = 0; attempt < 5; attempt++) {
        await post('/auth/sign-up', { email, password: 'short' });
      }
      const res = await post('/auth/sign-up', { email, password: PASSWORD });
      expect(res.status).toBe(429);
    });
  });

  describe('cross-site requests', () => {
    it('refuses a POST from another origin with 403, leaving the token unused', async () => {
      const signUp = await post('/auth/sign-up', {
        email: `ada-${randomUUID()}@example.com`,
        password: PASSWORD,
      });
      const cookie = signUp.headers.getSetCookie()[0]!.split(';')[0]!;

      const forged = await post('/auth/token/refresh', undefined, {
        cookie,
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
      });
      expect(forged.status).toBe(403);
      expect(
        ApiErrorResponseSchema.safeParse(await forged.json()).success,
      ).toBe(true);

      // Unused: the real web app can still refresh with it.
      const real = await post('/auth/token/refresh', undefined, {
        cookie,
        origin: WEB_ORIGIN,
        'sec-fetch-site': 'same-site',
      });
      expect(real.status).toBe(200);
    });

    it.each([
      ['another site', 'https://evil.example', 'cross-site'],
      ['another port on localhost', 'http://localhost:4000', 'same-site'],
    ])('refuses sign-in from %s', async (_label, origin, site) => {
      const res = await signIn(await account(), PASSWORD, {
        origin,
        'sec-fetch-site': site,
      });
      expect(res.status).toBe(403);
    });

    it('lets the web app through', async () => {
      const res = await signIn(await account(), PASSWORD, {
        origin: WEB_ORIGIN,
        'sec-fetch-site': 'same-site',
      });
      expect(res.status).toBe(200);
    });

    it('lets requests without an Origin through (curl, scripts)', async () => {
      expect((await signIn(await account())).status).toBe(200);
    });
  });
});

describe('per-IP rate limit', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      env: { THROTTLE_LIMIT: '3' },
      controllers: [HealthController],
    }));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  it('answers 429 once THROTTLE_LIMIT requests were made within a minute', async () => {
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await fetch(`${baseUrl}/health`)).status);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('uses the API error format', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(await res.json()).toMatchObject({
      statusCode: 429,
      message: TOO_MANY_REQUESTS_MESSAGE,
    });
  });
});

// specs/authentication: "Rate limits tell clients apart". On staging a
// request comes from the load balancer, with `X-Forwarded-For` holding what
// the client sent, then the visitor (added by CloudFront), then CloudFront
// (added by the load balancer).
describe('rate limits and X-Forwarded-For', () => {
  const VISITOR = '203.0.113.7';
  const OTHER_VISITOR = '198.51.100.20';
  const CLOUDFRONT = '130.176.0.1';
  let testDb: TestDb;
  let app: INestApplication | undefined;
  let baseUrl: string;

  beforeAll(async () => {
    testDb = await createTestDb();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  afterAll(async () => {
    await testDb.close();
  });

  async function start(env: Record<string, string>): Promise<void> {
    ({ app, baseUrl } = await createAuthTestApp(testDb, { env }));
  }

  /** A failed sign-in for one email; each call counts against its limit. */
  async function attempt(email: string, forwardedFor: string) {
    const res = await fetch(`${baseUrl}/auth/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': forwardedFor,
      },
      body: JSON.stringify({ email, password: 'wrong password' }),
    });
    return res.status;
  }

  const throughStaging = (visitor: string, sentByClient?: string) =>
    [sentByClient, visitor, CLOUDFRONT].filter(Boolean).join(', ');

  it('behind the proxies, one visitor cannot lock an email out for another', async () => {
    await start({ TRUSTED_PROXY_HOPS: '2' });
    const email = `ada-${randomUUID()}@example.com`;
    for (let i = 0; i < 5; i++) {
      expect(await attempt(email, throughStaging(VISITOR))).toBe(401);
    }

    expect(await attempt(email, throughStaging(VISITOR))).toBe(429);
    expect(await attempt(email, throughStaging(OTHER_VISITOR))).toBe(401);
  });

  it('behind the proxies, a made-up X-Forwarded-For does not reset the limit', async () => {
    await start({ TRUSTED_PROXY_HOPS: '2' });
    const email = `ada-${randomUUID()}@example.com`;
    for (let i = 0; i < 5; i++) {
      const fake = throughStaging(VISITOR, `10.0.0.${i}, 10.1.0.${i}`);
      expect(await attempt(email, fake)).toBe(401);
    }

    expect(await attempt(email, throughStaging(VISITOR, '10.0.0.9'))).toBe(429);
  });

  it('with no proxy (the default), ignores X-Forwarded-For', async () => {
    await start({});
    const email = `ada-${randomUUID()}@example.com`;
    for (let i = 0; i < 5; i++) {
      expect(await attempt(email, `10.0.0.${i}`)).toBe(401);
    }

    expect(await attempt(email, '10.0.0.9')).toBe(429);
  });
});
