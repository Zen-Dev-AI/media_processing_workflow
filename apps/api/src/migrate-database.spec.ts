import { migrateDatabase } from './migrate-database.js';

const URL = 'postgresql://postgres:postgres@localhost:5433/app_db';

function deps(apply: (url: string) => Promise<void>) {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    logs,
    errors,
    deps: {
      apply: vi.fn(apply),
      log: (message: string) => logs.push(message),
      logError: (message: string) => errors.push(message),
      now: vi.fn().mockReturnValueOnce(1000).mockReturnValueOnce(1250),
    },
  };
}

describe('migrateDatabase', () => {
  it('applies the migrations to DATABASE_URL and returns 0', async () => {
    const { deps: d, logs, errors } = deps(async () => {});

    await expect(migrateDatabase({ DATABASE_URL: URL }, d)).resolves.toBe(0);

    expect(d.apply).toHaveBeenCalledExactlyOnceWith(URL);
    expect(logs).toEqual(['[migrate] Database is up to date (250 ms)']);
    expect(errors).toEqual([]);
  });

  it('returns 1 and logs the error when a migration fails', async () => {
    const {
      deps: d,
      logs,
      errors,
    } = deps(async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:5433');
    });

    await expect(migrateDatabase({ DATABASE_URL: URL }, d)).resolves.toBe(1);

    expect(errors).toEqual(['[migrate] Migration failed:']);
    expect(logs).toEqual([]);
  });

  it('builds the URL from the separate fields of a deployed stage', async () => {
    const { deps: d } = deps(async () => {});
    const env = {
      DATABASE_HOST: 'db.internal',
      DATABASE_PORT: '5432',
      DATABASE_NAME: 'app_db',
      DATABASE_USER: 'app',
      DATABASE_PASSWORD: 'p@ss',
      DATABASE_SSL: 'require',
    };

    await expect(migrateDatabase(env, d)).resolves.toBe(0);

    expect(d.apply).toHaveBeenCalledExactlyOnceWith(
      'postgresql://app:p%40ss@db.internal:5432/app_db?sslmode=require',
    );
  });

  it('returns 1 without connecting when only some fields are set', async () => {
    const { deps: d, errors } = deps(async () => {});

    await expect(
      migrateDatabase({ DATABASE_HOST: 'db.internal' }, d),
    ).resolves.toBe(1);

    expect(d.apply).not.toHaveBeenCalled();
    expect(errors[0]).toMatch(
      /^\[migrate\] Invalid configuration: DATABASE_PORT: Set all of/,
    );
  });

  it.each([
    ['missing', {}],
    ['not a postgres URL', { DATABASE_URL: 'mysql://localhost/app' }],
  ])(
    'returns 1 without connecting when DATABASE_URL is %s',
    async (_label, env) => {
      const { deps: d, errors } = deps(async () => {});

      await expect(migrateDatabase(env, d)).resolves.toBe(1);

      expect(d.apply).not.toHaveBeenCalled();
      expect(errors[0]).toMatch(
        /^\[migrate\] Invalid configuration: DATABASE_URL: /,
      );
    },
  );
});
