import { CurrentUserSchema, TokenResponseSchema } from '@repo/contracts/auth';
import { ApiErrorResponseSchema } from '@repo/contracts/errors';
import type { Page } from '@playwright/test';
import {
  expect,
  submitSignIn,
  test,
  TEST_PASSWORD,
  uniqueEmail,
} from '../fixtures/auth.fixture.js';
import { API_URL, WEB_URL } from '../setup/env.js';

// The API half uses plain fetch, which keeps no cookies, so every test says
// exactly which refresh cookie it sends. The browser half goes through the
// real pages.

const COOKIE_NAME = '__Secure-media-refresh';
const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

/** A POST to the API, with an optional refresh cookie and extra headers. */
function post(
  path: string,
  options: {
    body?: unknown;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: {
      ...(options.body !== undefined && { 'content-type': 'application/json' }),
      ...(options.cookie !== undefined && {
        cookie: `${COOKIE_NAME}=${options.cookie}`,
      }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

function get(path: string, accessToken?: string): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {},
  });
}

const signUp = (email: string, password = TEST_PASSWORD) =>
  post('/auth/sign-up', { body: { email, password } });
const signIn = (email: string, password = TEST_PASSWORD) =>
  post('/auth/token', { body: { email, password } });
const refresh = (cookie: string) => post('/auth/token/refresh', { cookie });
const revoke = (cookie: string) => post('/auth/token/revoke', { cookie });

/** The refresh cookie's Set-Cookie header. */
function refreshSetCookie(res: Response): string {
  const header = res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${COOKIE_NAME}=`));
  expect(header, 'refresh cookie set').toBeDefined();
  return header ?? '';
}

/** The refresh token value from a response's Set-Cookie header. */
function refreshCookieValue(res: Response): string {
  const value = refreshSetCookie(res)
    .split(';')[0]
    ?.slice(COOKIE_NAME.length + 1);
  expect(value, 'refresh cookie value').toBeTruthy();
  return value ?? '';
}

async function expectError(
  res: Response,
  statusCode: number,
  message?: string,
): Promise<void> {
  expect(res.status).toBe(statusCode);
  const body = ApiErrorResponseSchema.parse(await res.json());
  expect(body.statusCode).toBe(statusCode);
  if (message !== undefined) {
    expect(body.message).toBe(message);
  }
}

test.describe('Authentication (API)', () => {
  test('sign-up returns an access token and sets the refresh cookie', async () => {
    const email = uniqueEmail();
    const res = await signUp(`  ${email.toUpperCase()} `);
    expect(res.status).toBe(201);

    const body = TokenResponseSchema.parse(await res.json());
    expect(body.user.email).toBe(email);
    expect(body).not.toHaveProperty('refreshToken');

    const cookie = refreshSetCookie(res);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/auth/token');
    expect(cookie).toContain(`Max-Age=${REFRESH_TOKEN_TTL_SECONDS}`);

    const me = await get('/auth/me', body.accessToken);
    expect(me.status).toBe(200);
    expect(CurrentUserSchema.parse(await me.json())).toEqual(body.user);
  });

  test('a second sign-up with the same email is refused with 409', async () => {
    const email = uniqueEmail();
    expect((await signUp(email)).status).toBe(201);

    await expectError(
      await signUp(email.toUpperCase(), 'another password'),
      409,
      'An account with this email already exists',
    );
  });

  test('a wrong password and an unknown email fail the same way', async () => {
    const email = uniqueEmail();
    expect((await signUp(email)).status).toBe(201);

    await expectError(
      await signIn(email, 'wrong password'),
      401,
      'Email or password is wrong',
    );
    await expectError(
      await signIn(uniqueEmail()),
      401,
      'Email or password is wrong',
    );

    const ok = await signIn(email);
    expect(ok.status).toBe(200);
    expect(TokenResponseSchema.parse(await ok.json()).user.email).toBe(email);
  });

  test('refresh rotates the token, and reusing an old one revokes the family', async () => {
    const first = refreshCookieValue(await signUp(uniqueEmail()));

    const rotated = await refresh(first);
    expect(rotated.status).toBe(200);
    TokenResponseSchema.parse(await rotated.json());
    const second = refreshCookieValue(rotated);
    expect(second).not.toBe(first);

    // Reusing the rotated-out token is treated as theft: it fails, and so
    // does the token issued in its place.
    await expectError(await refresh(first), 401);
    await expectError(await refresh(second), 401);
  });

  test('sign-out revokes the refresh token and clears the cookie', async () => {
    const token = refreshCookieValue(await signUp(uniqueEmail()));

    const res = await revoke(token);
    expect(res.status).toBe(204);
    expect(refreshSetCookie(res)).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);

    await expectError(await refresh(token), 401);
    // Signing out again, or with no cookie, still answers 204.
    expect((await revoke(token)).status).toBe(204);
    expect((await post('/auth/token/revoke')).status).toBe(204);
  });

  test('protected routes answer 401 without a valid access token', async ({
    account,
  }) => {
    for (const res of [
      await get('/jobs'),
      await get('/auth/me'),
      await get('/jobs', 'not-a-token'),
      await post('/uploads', {
        body: { filename: 'clip.mp4', contentType: 'video/mp4', sizeBytes: 1 },
      }),
    ]) {
      await expectError(res, 401);
    }

    expect((await get('/jobs', account.accessToken)).status).toBe(200);
    // Health stays public for probes.
    expect((await get('/health')).status).toBe(200);
  });

  test('the sixth sign-in attempt for one email within the window answers 429', async () => {
    const email = uniqueEmail();
    expect((await signUp(email)).status).toBe(201);

    // Limits are counted per route, so the sign-up above does not count.
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(
        (await signIn(email, 'wrong password')).status,
        `attempt ${attempt}`,
      ).toBe(401);
    }
    // Even the right password is refused until the window passes.
    await expectError(
      await signIn(email),
      429,
      'Too many attempts, try again later',
    );
  });

  test('a POST from another origin is refused with 403', async () => {
    const email = uniqueEmail();
    expect((await signUp(email)).status).toBe(201);

    const crossSite = {
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
    };
    await expectError(
      await post('/auth/token', {
        body: { email, password: TEST_PASSWORD },
        headers: crossSite,
      }),
      403,
    );

    const sameSite = { origin: WEB_URL, 'sec-fetch-site': 'same-site' };
    const fromWebApp = await post('/auth/token', {
      body: { email, password: TEST_PASSWORD },
      headers: sameSite,
    });
    expect(fromWebApp.status).toBe(200);
  });
});

/** The signed-in email in the header, once the page has signed in. */
const signedInEmail = (page: Page) => page.getByTestId('signed-in-email');

test.describe('Authentication (pages)', () => {
  test('signing up lands on the jobs page signed in', async ({
    context,
    resetDb,
  }) => {
    await resetDb();
    const page = await context.newPage();
    const email = uniqueEmail();

    await page.goto('/sign-up');
    const form = page.getByTestId('sign-up-form');
    await expect(form).toBeVisible();
    await form.getByLabel('Email').fill(email);
    await form.getByLabel('Password').fill(TEST_PASSWORD);
    await form.getByRole('button', { name: 'Sign up' }).click();

    await expect(signedInEmail(page)).toHaveText(email);
    await expect(page).toHaveURL(`${WEB_URL}/jobs`);
    await expect(page.getByTestId('empty-jobs')).toBeVisible();
  });

  test('a wrong password shows an error and stays on sign-in', async ({
    context,
    account,
  }) => {
    const page = await context.newPage();
    await page.goto('/sign-in');
    await submitSignIn(page, account.email, 'wrong password');

    await expect(page.getByTestId('auth-error')).toHaveText(
      'Email or password is wrong',
    );
    await expect(page.getByTestId('sign-in-form')).toBeVisible();
    await expect(signedInEmail(page)).toHaveCount(0);
  });

  test('a signed-out visit to /jobs signs in and returns to /jobs', async ({
    context,
    account,
  }) => {
    const page = await context.newPage();
    await page.goto('/jobs');

    await expect(page.getByTestId('sign-in-form')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/sign-in');
    expect(new URL(page.url()).searchParams.get('redirect')).toContain('/jobs');

    await submitSignIn(page, account.email, account.password);
    await expect(signedInEmail(page)).toHaveText(account.email);
    await expect(page.getByTestId('empty-jobs')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/jobs');
  });

  test('a reload stays signed in', async ({ page, account }) => {
    await page.goto('/jobs');
    await expect(signedInEmail(page)).toHaveText(account.email);

    await page.reload();
    await expect(page.getByTestId('empty-jobs')).toBeVisible();
    await expect(signedInEmail(page)).toHaveText(account.email);
  });

  test('signing out returns to sign-in and closes the signed-in pages', async ({
    page,
  }) => {
    await page.goto('/jobs');
    await page.getByRole('button', { name: 'Sign out' }).click();

    await expect(page.getByTestId('sign-in-form')).toBeVisible();
    await expect(signedInEmail(page)).toHaveCount(0);

    // A reload cannot sign back in: the refresh token was revoked.
    await page.goto('/jobs');
    await expect(page.getByTestId('sign-in-form')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/sign-in');
  });
});
