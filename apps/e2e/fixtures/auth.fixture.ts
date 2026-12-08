import { randomUUID } from 'node:crypto';
import {
  type APIRequestContext,
  expect,
  type Page,
  request as playwrightRequest,
} from '@playwright/test';
import { type TokenResponse, TokenResponseSchema } from '@repo/contracts/auth';
import { API_URL } from '../setup/env.js';
import { test as dbTest } from './db.fixture.js';

/** A user signed up through the API for one test. */
export interface Account {
  email: string;
  password: string;
  accessToken: string;
  userId: string;
}

export interface AuthFixtures {
  /** A fresh user, signed up after the database is emptied. */
  account: Account;
  /** API requests carrying the account's bearer token. */
  request: APIRequestContext;
  /** A browser page signed in as the account through the sign-in page. */
  page: Page;
}

/** A unique, valid email, so tests never share an account or a rate limit. */
export function uniqueEmail(): string {
  return `user-${randomUUID()}@example.test`;
}

export const TEST_PASSWORD = 'correct horse battery staple';

/** Signs up `email` through the API and returns the token response. */
export async function signUpThroughApi(
  request: APIRequestContext,
  email: string,
  password: string = TEST_PASSWORD,
): Promise<TokenResponse> {
  const res = await request.post(`${API_URL}/auth/sign-up`, {
    data: { email, password },
  });
  expect(res.status(), await res.text()).toBe(201);
  return TokenResponseSchema.parse(await res.json());
}

/** Fills and submits the sign-in form; the caller checks the outcome. */
export async function submitSignIn(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  const form = page.getByTestId('sign-in-form');
  await expect(form).toBeVisible();
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Password').fill(password);
  await form.getByRole('button', { name: 'Sign in' }).click();
}

/**
 * Every test that uses `account`, `request` or `page` starts from an empty
 * database with one signed-up user. The reset happens here, before the
 * sign-up, rather than in a `beforeEach` that could run after it.
 */
export const test = dbTest.extend<AuthFixtures>({
  account: async ({ resetDb }, use) => {
    await resetDb();
    const api = await playwrightRequest.newContext();
    try {
      const email = uniqueEmail();
      const tokens = await signUpThroughApi(api, email);
      await use({
        email,
        password: TEST_PASSWORD,
        accessToken: tokens.accessToken,
        userId: tokens.user.id,
      });
    } finally {
      await api.dispose();
    }
  },
  request: async ({ account }, use) => {
    const api = await playwrightRequest.newContext({
      extraHTTPHeaders: { authorization: `Bearer ${account.accessToken}` },
    });
    try {
      await use(api);
    } finally {
      await api.dispose();
    }
  },
  page: async ({ page, account }, use) => {
    await page.goto('/sign-in');
    await submitSignIn(page, account.email, account.password);
    await expect(page.getByTestId('signed-in-email')).toHaveText(account.email);
    await use(page);
  },
});

export { expect } from '@playwright/test';
