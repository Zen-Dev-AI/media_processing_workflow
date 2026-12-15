import type { PasswordHasher } from '@nestjs/authentication';
import { ConflictException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { CurrentUser } from '@repo/contracts/auth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { DevUserSeeder } from './dev-user.seeder.js';
import type { UserCredentials, UsersRepository } from './users.repository.js';

const EMAIL = 'admin@test.com';
const PASSWORD = 'a-long-enough-password';
const HASH = 'hashed-password';

type Settings = Pick<
  EnvConfig,
  'NODE_ENV' | 'DEV_USER_EMAIL' | 'DEV_USER_PASSWORD'
>;

function config(settings: Partial<Settings>): ConfigService<EnvConfig, true> {
  const values: Settings = {
    NODE_ENV: 'development',
    DEV_USER_EMAIL: EMAIL,
    DEV_USER_PASSWORD: PASSWORD,
    ...settings,
  };
  return {
    get: (key: keyof Settings) => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

/** An in-memory `users` table with the repository's lookup and create. */
class FakeUsers {
  readonly rows = new Map<string, UserCredentials>();
  createError: Error | undefined;

  findCredentialsByEmail = vi.fn(
    async (email: string): Promise<UserCredentials | undefined> =>
      this.rows.get(email),
  );

  create = vi.fn(
    async (email: string, passwordHash: string): Promise<CurrentUser> => {
      if (this.createError) {
        throw this.createError;
      }
      const user = { id: `user-${this.rows.size + 1}`, email };
      this.rows.set(email, { ...user, passwordHash });
      return user;
    },
  );
}

describe('DevUserSeeder', () => {
  let users: FakeUsers;
  let hash: ReturnType<typeof vi.fn>;
  let logs: string[];

  const seeder = (settings: Partial<Settings> = {}) =>
    new DevUserSeeder(
      config(settings),
      users as unknown as UsersRepository,
      { hash } as unknown as PasswordHasher,
    );

  beforeEach(() => {
    users = new FakeUsers();
    hash = vi.fn(async () => HASH);
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((message) => {
        logs.push(String(message));
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates the user with a hashed password when it is missing', async () => {
    await seeder().onApplicationBootstrap();

    expect(hash).toHaveBeenCalledWith(PASSWORD);
    expect(users.create).toHaveBeenCalledWith(EMAIL, HASH);
    expect(users.rows.get(EMAIL)?.passwordHash).toBe(HASH);
    expect(logs).toEqual([`Development user ${EMAIL} created`]);
  });

  it('creates it only once across restarts', async () => {
    await seeder().onApplicationBootstrap();
    await seeder().onApplicationBootstrap();

    expect(users.create).toHaveBeenCalledTimes(1);
    expect(users.rows.size).toBe(1);
    expect(logs.at(-1)).toBe(`Development user ${EMAIL} already exists`);
  });

  it('leaves an existing user and its password unchanged', async () => {
    users.rows.set(EMAIL, {
      id: 'existing',
      email: EMAIL,
      passwordHash: 'their-own-hash',
    });

    await seeder().onApplicationBootstrap();

    expect(hash).not.toHaveBeenCalled();
    expect(users.create).not.toHaveBeenCalled();
    expect(users.rows.get(EMAIL)?.passwordHash).toBe('their-own-hash');
  });

  it('counts a 409 from create as already existing', async () => {
    users.createError = new ConflictException('taken');

    await expect(seeder().onApplicationBootstrap()).resolves.toBeUndefined();
    expect(logs).toEqual([`Development user ${EMAIL} already exists`]);
  });

  it('does nothing when the settings are unset', async () => {
    await seeder({
      DEV_USER_EMAIL: undefined,
      DEV_USER_PASSWORD: undefined,
    }).onApplicationBootstrap();

    expect(users.findCredentialsByEmail).not.toHaveBeenCalled();
    expect(users.create).not.toHaveBeenCalled();
  });

  it.each(['test', 'production'] as const)(
    'does nothing when NODE_ENV is %s',
    async (NODE_ENV) => {
      await seeder({ NODE_ENV }).onApplicationBootstrap();

      expect(users.findCredentialsByEmail).not.toHaveBeenCalled();
      expect(users.create).not.toHaveBeenCalled();
    },
  );

  it('lets a repository error stop startup', async () => {
    users.findCredentialsByEmail.mockRejectedValueOnce(
      new Error('relation "users" does not exist'),
    );

    await expect(seeder().onApplicationBootstrap()).rejects.toThrow(
      'relation "users" does not exist',
    );
  });

  it('never logs the password or its hash', async () => {
    await seeder().onApplicationBootstrap();
    await seeder().onApplicationBootstrap();
    users.rows.clear();
    users.createError = new ConflictException('taken');
    await seeder().onApplicationBootstrap();

    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(PASSWORD);
      expect(line).not.toContain(HASH);
    }
  });
});
