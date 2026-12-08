import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { session } from '~/auth/session';
import { signIn } from './auth';
import { api, setSignedOutHandler } from './client';

const USER = {
  id: '0f8fad5b-d9cb-469f-a165-70867728950e',
  email: 'ada@example.com',
};

const tokenBody = (accessToken: string) =>
  JSON.stringify({ accessToken, expiresIn: 900, user: USER });

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  });

/**
 * A fake API: `/auth/token/refresh` issues `token-<n>` (or fails), and every
 * other route accepts only the latest token. Records each request.
 */
function fakeApi({ refreshSucceeds = true } = {}) {
  let issued = 0;
  let latest = 'token-0';
  const requests: Request[] = [];
  const fetchMock = vi.fn(async (input: Request) => {
    requests.push(input);
    const path = new URL(input.url).pathname;
    if (path === '/auth/token/refresh') {
      // Let concurrent callers pile up before answering.
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (!refreshSucceeds) {
        return json(
          '{"statusCode":401,"message":"Refresh token invalid","timestamp":"2026-01-01T00:00:00.000Z"}',
          401,
        );
      }
      latest = `token-${++issued}`;
      return json(tokenBody(latest));
    }
    if (path === '/auth/token') {
      return json(tokenBody(latest));
    }
    if (input.headers.get('authorization') !== `Bearer ${latest}`) {
      return json(
        '{"statusCode":401,"message":"Unauthorized","timestamp":"2026-01-01T00:00:00.000Z"}',
        401,
      );
    }
    return json(
      JSON.stringify({ path, body: input.body ? await input.text() : null }),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    requests,
    refreshCalls: () =>
      requests.filter((r) => new URL(r.url).pathname === '/auth/token/refresh')
        .length,
    expireTokens: () => {
      latest = 'token-rotated-on-server';
    },
  };
}

describe('api client', () => {
  const signedOut = vi.fn();

  beforeEach(() => {
    session.clear();
    signedOut.mockReset();
    setSignedOutHandler(signedOut);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the access token as a bearer header', async () => {
    const fake = fakeApi();
    session.start({ accessToken: 'token-0', expiresIn: 900, user: USER });
    await api.get('jobs').json();
    expect(fake.requests[0]!.headers.get('authorization')).toBe(
      'Bearer token-0',
    );
  });

  it('refreshes once for concurrent 401s, then retries each request', async () => {
    const fake = fakeApi();
    session.start({ accessToken: 'expired', expiresIn: 900, user: USER });

    const results = await Promise.all([
      api.get('jobs').json<{ path: string }>(),
      api.get('jobs').json<{ path: string }>(),
      api
        .post('uploads', { json: { filename: 'clip.mp4' } })
        .json<{ body: string }>(),
    ]);

    expect(fake.refreshCalls()).toBe(1);
    expect(session.accessToken).toBe('token-1');
    expect(results[0]).toMatchObject({ path: '/jobs' });
    // The retried POST still carries its body.
    expect(results[2]).toMatchObject({ body: '{"filename":"clip.mp4"}' });
    expect(signedOut).not.toHaveBeenCalled();
  });

  it('refreshes on page load (no token) when a request is made', async () => {
    const fake = fakeApi();
    await api.get('jobs').json();
    expect(fake.refreshCalls()).toBe(1);
    expect(session.user).toEqual(USER);
  });

  it('clears the session and signs out when the refresh fails', async () => {
    fakeApi({ refreshSucceeds: false });
    session.start({ accessToken: 'expired', expiresIn: 900, user: USER });

    await expect(api.get('jobs').json()).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(session.accessToken).toBeNull();
    expect(session.user).toBeNull();
    expect(signedOut).toHaveBeenCalledTimes(1);
  });

  it('does not send cookies on API calls, only on the token endpoints', async () => {
    const fake = fakeApi();
    session.start({ accessToken: 'expired', expiresIn: 900, user: USER });
    await api.get('jobs').json();
    await signIn({ email: USER.email, password: 'correct horse battery' });

    const credentials = fake.requests.map((r) => [
      new URL(r.url).pathname,
      r.credentials,
    ]);
    expect(credentials).toEqual([
      ['/jobs', 'same-origin'],
      ['/auth/token/refresh', 'include'],
      ['/jobs', 'same-origin'],
      ['/auth/token', 'include'],
    ]);
  });

  it('does not refresh again when the retried request still gets 401', async () => {
    const fake = fakeApi();
    session.start({ accessToken: 'expired', expiresIn: 900, user: USER });
    // The refreshed token is rejected too (the server rotated the key).
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input) => {
      const res = await original(input as Request);
      if (new URL((input as Request).url).pathname === '/auth/token/refresh') {
        fake.expireTokens();
      }
      return res;
    });

    await expect(api.get('jobs').json()).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(fake.refreshCalls()).toBe(1);
  });
});

describe('session.refresh', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    session.clear();
  });

  it('shares one request between concurrent callers', async () => {
    const fake = fakeApi();
    const results = await Promise.all([
      session.refresh(),
      session.refresh(),
      session.refresh(),
    ]);
    expect(results).toEqual([true, true, true]);
    expect(fake.refreshCalls()).toBe(1);
  });

  it('starts a new request once the previous one finished', async () => {
    const fake = fakeApi();
    await session.refresh();
    await session.refresh();
    expect(fake.refreshCalls()).toBe(2);
  });

  it('returns false and clears the session when the sign-in has ended', async () => {
    fakeApi({ refreshSucceeds: false });
    session.start({ accessToken: 'token-0', expiresIn: 900, user: USER });
    expect(await session.refresh()).toBe(false);
    expect(session.accessToken).toBeNull();
  });
});
