import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { TokenResponseSchema } from '@repo/contracts/auth';
import { users } from '@repo/db';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { createAuthTestApp } from './auth-test-app.factory.js';
import { SIGN_IN_FAILED_MESSAGE } from './auth.controller.js';

const COOKIE = '__Secure-media-refresh';
const PASSWORD = 'correct horse battery';
const DAY_MS = 86_400_000;

// specs/authentication: Sign up, Sign in, Refresh the access token, Reused
// refresh tokens end the sign-in, Sign-ins expire, The refresh token is out
// of reach of page scripts, Sign out. Real HTTP, the real module, PGlite.
describe('AuthController', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;
  let clock: number;
  // A fresh account per test: the per-email rate limit (5 per 15 minutes)
  // would otherwise trip across tests.
  let email: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      now: () => clock,
    }));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  beforeEach(async () => {
    clock = Date.now();
    email = `ada-${randomUUID()}@example.com`;
    await testDb.reset();
  });

  const post = (path: string, body?: unknown, cookie?: string) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(cookie && { cookie: `${COOKIE}=${cookie}` }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const signUp = (address = email, password = PASSWORD) =>
    post('/auth/sign-up', { email: address, password });
  const signIn = (address = email, password = PASSWORD) =>
    post('/auth/token', { email: address, password });
  const refresh = (cookie?: string) =>
    post('/auth/token/refresh', undefined, cookie);
  const revoke = (cookie?: string) =>
    post('/auth/token/revoke', undefined, cookie);

  /** The refresh cookie's Set-Cookie header, or undefined. */
  const setCookie = (res: Response) =>
    res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));

  /** The refresh token the response set. */
  const refreshTokenOf = (res: Response): string => {
    const header = setCookie(res);
    if (!header) throw new Error('no refresh cookie set');
    return decodeURIComponent(header.slice(COOKIE.length + 1).split(';')[0]!);
  };

  const userCount = async () => (await testDb.db.select().from(users)).length;

  describe('POST /auth/sign-up', () => {
    it('creates the account and signs it in', async () => {
      const res = await signUp();
      expect(res.status).toBe(201);
      const text = await res.text();
      const body = TokenResponseSchema.parse(JSON.parse(text));
      expect(Object.keys(JSON.parse(text)).sort()).toEqual([
        'accessToken',
        'expiresIn',
        'user',
      ]);
      expect(body.expiresIn).toBe(900);
      expect(body.user.email).toBe(email);
      expect(setCookie(res)).toBeDefined();
      // Neither the password nor its hash ever leaves the API.
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toMatch(/scrypt|passwordHash|password_hash/i);
    });

    it('answers 409 for an email that already has an account', async () => {
      await signUp();
      const res = await signUp(` ${email.toUpperCase()}`, 'another password');
      expect(res.status).toBe(409);
      expect(setCookie(res)).toBeUndefined();
      expect(await userCount()).toBe(1);
    });

    it.each([
      ['a malformed email', 'not-an-email', PASSWORD],
      ['a 7 character password', 'ada@example.com', 'p'.repeat(7)],
      ['a 129 character password', 'bob@example.com', 'p'.repeat(129)],
    ])('answers 400 for %s', async (_label, email, password) => {
      const res = await signUp(email, password);
      expect(res.status).toBe(400);
      expect((await res.json()).message).toMatch(/email|password/);
      expect(await userCount()).toBe(0);
    });
  });

  describe('POST /auth/token (sign in)', () => {
    beforeEach(async () => {
      await signUp();
    });

    it('signs in with the right password', async () => {
      const res = await signIn(` ${email.toUpperCase()} `);
      expect(res.status).toBe(200);
      const body = TokenResponseSchema.parse(await res.json());
      expect(body.user.email).toBe(email);
      expect(setCookie(res)).toBeDefined();
    });

    it('gives a wrong password and an unknown email the same 401', async () => {
      const wrong = await signIn(email, 'wrong password');
      const unknown = await signIn(`bob-${randomUUID()}@example.com`, PASSWORD);
      expect([wrong.status, unknown.status]).toEqual([401, 401]);
      const [a, b] = [await wrong.json(), await unknown.json()];
      expect(a.message).toBe(SIGN_IN_FAILED_MESSAGE);
      expect(b.message).toBe(a.message);
      expect(setCookie(wrong)).toBeUndefined();
      expect(setCookie(unknown)).toBeUndefined();
    });
  });

  describe('the refresh cookie', () => {
    it('is HttpOnly, Secure, SameSite=Strict, scoped to /auth/token, kept 7 days', async () => {
      const header = setCookie(await signUp());
      const attributes = header!.split(/;\s*/).slice(1);
      expect(attributes).toEqual(
        expect.arrayContaining([
          'HttpOnly',
          'Secure',
          'SameSite=Strict',
          'Path=/auth/token',
          'Max-Age=604800',
        ]),
      );
    });

    it('never appears in a body', async () => {
      const res = await signUp();
      const token = refreshTokenOf(res);
      expect(await res.text()).not.toContain(token);
      const refreshed = await refresh(token);
      expect(await refreshed.text()).not.toContain(refreshTokenOf(refreshed));
    });
  });

  describe('POST /auth/token/refresh', () => {
    it('returns a new access token and replaces the cookie', async () => {
      const first = await signUp();
      const { accessToken } = await first.json();
      const token = refreshTokenOf(first);
      clock += 1000; // a new `iat`, so a new access token

      const res = await refresh(token);
      expect(res.status).toBe(200);
      const body = TokenResponseSchema.parse(await res.json());
      expect(body.accessToken).not.toBe(accessToken);
      expect(body.user.email).toBe(email);
      expect(refreshTokenOf(res)).not.toBe(token);
    });

    it('answers 401 without a cookie', async () => {
      expect((await refresh()).status).toBe(401);
    });

    it('answers 401 for an unknown token', async () => {
      expect((await refresh('not-a-real-token')).status).toBe(401);
    });

    it('ends the sign-in when a used token comes back', async () => {
      const original = refreshTokenOf(await signUp());
      const successor = refreshTokenOf(await refresh(original));

      expect((await refresh(original)).status).toBe(401);
      // The holder of the successor is signed out too.
      expect((await refresh(successor)).status).toBe(401);
    });

    it('ends the sign-in 7 days after it started, however often it refreshed', async () => {
      let token = refreshTokenOf(await signUp());
      for (const day of [3, 6]) {
        clock += 3 * DAY_MS;
        const res = await refresh(token);
        expect(res.status, `refresh on day ${day}`).toBe(200);
        token = refreshTokenOf(res);
      }
      clock += DAY_MS + 1000; // 7 days and a second after sign-in

      expect((await refresh(token)).status).toBe(401);
    });
  });

  describe('POST /auth/token/revoke (sign out)', () => {
    it('answers 204, clears the cookie and ends the sign-in', async () => {
      const token = refreshTokenOf(await signUp());

      const res = await revoke(token);
      expect(res.status).toBe(204);
      const cleared = setCookie(res);
      expect(cleared).toMatch(/Path=\/auth\/token/);
      expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);

      expect((await refresh(token)).status).toBe(401);
    });

    it('answers 204 without a cookie', async () => {
      expect((await revoke()).status).toBe(204);
    });

    it('answers 204 for an unknown token', async () => {
      expect((await revoke('not-a-real-token')).status).toBe(204);
    });
  });
});

describe('AuthController with COOKIE_SECURE=false', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      env: { COOKIE_SECURE: 'false' },
    }));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  it('sets a cookie without Secure, and without the __Secure- prefix browsers would then refuse', async () => {
    const res = await fetch(`${baseUrl}/auth/sign-up`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ada@example.com', password: PASSWORD }),
    });
    const [cookie] = res.headers.getSetCookie();
    expect(cookie).toMatch(/^media-refresh=/);
    expect(cookie).not.toMatch(/;\s*Secure/);
    expect(cookie).toMatch(/HttpOnly/);
  });
});

// deployed-stage: Session survives a reload. Behind one public address the
// API lives under /api, and the refresh cookie must follow it there.
describe('AuthController with API_BASE_PATH=api (add-staging-stage D8)', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      env: { API_BASE_PATH: '/api/' },
    }));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  const post = (path: string, body?: unknown, cookie?: string) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(cookie && { cookie }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it('serves the routes under /api only', async () => {
    const body = { email: 'ada@example.com', password: PASSWORD };
    expect((await post('/auth/sign-up', body)).status).toBe(404);
    expect((await post('/api/auth/sign-up', body)).status).toBe(201);
  });

  it('scopes the cookie to /api/auth/token and refreshes with it there', async () => {
    const signedIn = await post('/api/auth/token', {
      email: 'ada@example.com',
      password: PASSWORD,
    });
    expect(signedIn.status).toBe(200);
    const header = signedIn.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${COOKIE}=`))!;
    expect(header).toMatch(/;\s*Path=\/api\/auth\/token(;|$)/);

    const refreshed = await post(
      '/api/auth/token/refresh',
      undefined,
      header.split(';')[0],
    );
    expect(refreshed.status).toBe(200);
    expect(TokenResponseSchema.parse(await refreshed.json())).toBeDefined();
  });
});
