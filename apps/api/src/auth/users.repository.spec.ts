import { ConflictException } from '@nestjs/common';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { UsersRepository } from './users.repository.js';

// Real SQL on PGlite (walking-skeleton design D13).
describe('UsersRepository', () => {
  let testDb: TestDb;
  let repository: UsersRepository;

  beforeAll(async () => {
    testDb = await createTestDb();
    repository = new UsersRepository(testDb.db);
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  it('creates a user and returns it without the hash', async () => {
    const user = await repository.create('ada@example.com', 'hash');
    expect(user).toEqual({ id: expect.any(String), email: 'ada@example.com' });
    expect(user).not.toHaveProperty('passwordHash');
  });

  it('raises a conflict for a taken email', async () => {
    await repository.create('ada@example.com', 'hash');
    await expect(
      repository.create('ada@example.com', 'other'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('finds a user by id, without the hash', async () => {
    const created = await repository.create('ada@example.com', 'hash');
    const found = await repository.findById(created.id);
    expect(found).toEqual(created);
    expect(found).not.toHaveProperty('passwordHash');
  });

  it.each([
    ['an unknown uuid', '0f8fad5b-d9cb-469f-a165-70867728950e'],
    ['a value that is not a uuid', 'user-1'],
  ])('finds nothing for %s', async (_label, id) => {
    expect(await repository.findById(id)).toBeUndefined();
  });

  it('finds credentials by email, with the hash', async () => {
    const created = await repository.create('ada@example.com', 'hash');
    expect(await repository.findCredentialsByEmail('ada@example.com')).toEqual({
      ...created,
      passwordHash: 'hash',
    });
    expect(
      await repository.findCredentialsByEmail('bob@example.com'),
    ).toBeUndefined();
  });
});
