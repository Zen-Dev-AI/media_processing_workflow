import { users } from '@repo/db';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { createAuthTestApp } from './auth-test-app.factory.js';

const EMAIL = 'admin@test.com';
const PASSWORD = 'a-long-enough-password';

const DEV_USER_ENV = {
  NODE_ENV: 'development',
  DEV_USER_EMAIL: EMAIL,
  DEV_USER_PASSWORD: PASSWORD,
};

// specs/authentication: "Development user" (add-dev-user D1, D3), with the
// real AuthModule, password hashing and sign-in on PGlite.
describe('Development user', () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(async () => {
    await testDb.close();
  });

  const userCount = async () => (await testDb.db.select().from(users)).length;

  /** Starts the app with `env`, runs `use` against it, then closes it. */
  async function withApp(
    env: Record<string, string>,
    use: (baseUrl: string) => Promise<void> = async () => {},
  ): Promise<void> {
    const { app, baseUrl } = await createAuthTestApp(testDb, { env });
    try {
      await use(baseUrl);
    } finally {
      await app.close();
    }
  }

  const signIn = (baseUrl: string, password = PASSWORD) =>
    fetch(`${baseUrl}/auth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password }),
    });

  it('exists on startup and signs in with the configured password', async () => {
    await withApp(DEV_USER_ENV, async (baseUrl) => {
      expect((await signIn(baseUrl)).status).toBe(200);
      expect((await signIn(baseUrl, 'a-wrong-password')).status).toBe(401);
    });
  });

  it('is created once across restarts', async () => {
    await withApp(DEV_USER_ENV);
    await withApp(DEV_USER_ENV);

    expect(await userCount()).toBe(1);
  });

  it('is not created in the test environment', async () => {
    await withApp({ ...DEV_USER_ENV, NODE_ENV: 'test' });

    expect(await userCount()).toBe(0);
  });
});
