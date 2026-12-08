import {
  AuthenticationStorage,
  type RefreshTokenRecord,
  type RefreshTokenStore,
} from '@nestjs/authentication';
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import { users } from '@repo/db';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { DrizzleRefreshTokenStore } from './drizzle-refresh-token.store.js';

// The package's own contract suite, on PGlite. The D11 spike found PGlite
// enough for the concurrency cases: a store that reads and then writes
// fails them here as it does on Postgres.
describe('DrizzleRefreshTokenStore', () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
  });

  afterAll(async () => {
    await testDb.close();
  });

  const newStore = () =>
    new DrizzleRefreshTokenStore(
      testDb.db,
      new AuthenticationStorage({ contracts: [], allowInMemoryStorage: true }),
    );

  it('registers itself as the refresh token store', () => {
    const storage = new AuthenticationStorage({
      contracts: [],
      allowInMemoryStorage: true,
    });
    const store = new DrizzleRefreshTokenStore(testDb.db, storage);
    expect(storage.refreshTokens).toBe(store);
  });

  const cases = authenticationStoreContract(
    async () => {
      await testDb.reset();
      return { refreshTokens: new ContractUserIds(testDb, newStore()) };
    },
    { contracts: ['refreshTokens'], concurrent: true },
  );

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    // run() rejects with an assertion error when the store breaks the case.
    await expect(c.run()).resolves.toBeUndefined();
  });
});

/**
 * The suite invents user ids (`user-<uuid>`), while `refresh_tokens.user_id`
 * is a uuid that must name a real user. This test-only wrapper creates a user
 * for each suite id and translates ids on the way in and out; every token
 * operation still runs on the real store.
 */
class ContractUserIds implements RefreshTokenStore {
  private readonly toDb = new Map<string, Promise<string>>();
  private readonly fromDb = new Map<string, string>();

  constructor(
    private readonly testDb: TestDb,
    private readonly store: RefreshTokenStore,
  ) {}

  private dbUserId(userId: string): Promise<string> {
    let id = this.toDb.get(userId);
    if (!id) {
      id = this.testDb.db
        .insert(users)
        .values({ email: `${userId}@example.com`, passwordHash: 'x' })
        .returning({ id: users.id })
        .then(([row]) => {
          if (!row) throw new Error('user insert returned no row');
          this.fromDb.set(row.id, userId);
          return row.id;
        });
      this.toDb.set(userId, id);
    }
    return id;
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const record = await this.store.getRefreshToken(id);
    return record && { ...record, userId: this.fromDb.get(record.userId)! };
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    const userId = await this.dbUserId(record.userId);
    await this.store.saveRefreshToken({ ...record, userId });
  }

  markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    return this.store.markRefreshTokenUsed(id, at);
  }

  revokeRefreshTokenFamily(familyId: string): Promise<void> {
    return this.store.revokeRefreshTokenFamily(familyId);
  }

  isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    return this.store.isRefreshTokenFamilyRevoked(familyId);
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    const id = this.toDb.get(userId);
    if (id) {
      await this.store.revokeUserRefreshTokens(await id);
    }
  }
}
