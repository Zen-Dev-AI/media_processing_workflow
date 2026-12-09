import { randomUUID } from 'node:crypto';
import { TokenService } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { createAuthTestApp } from '../auth/auth-test-app.factory.js';
import { UsersRepository } from '../auth/users.repository.js';
import { OUTPUT_STORAGE } from '../storage/output-storage.js';
import {
  fakeOutputStorage,
  insertJob,
  insertSteps,
  succeededSteps,
} from './jobs.factory.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';

// Over real HTTP, behind the real authentication guard, with the real
// JobsService on PGlite and a fake OutputStorage.
describe('JobsController', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;
  let authorization: string;
  const outputs = fakeOutputStorage();

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      controllers: [JobsController],
      providers: [JobsService, { provide: OUTPUT_STORAGE, useValue: outputs }],
    }));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
    const user = await app
      .get(UsersRepository)
      .create(`${randomUUID()}@example.com`, 'hash');
    const { accessToken } = await app.get(TokenService).issue(user.id);
    authorization = `Bearer ${accessToken}`;
  });

  const get = (path: string, auth: string | null = authorization) =>
    fetch(`${baseUrl}${path}`, {
      headers: auth ? { authorization: auth } : {},
    });

  describe('GET /jobs/:id', () => {
    it('returns the job with its steps and outputs', async () => {
      const job = await insertJob(testDb.db, { status: 'awaiting_review' });
      await insertSteps(testDb.db, job.id, succeededSteps('thumbnail'));

      const res = await get(`/jobs/${job.id}`);

      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        job: {
          id: string;
          steps: unknown[];
          outputs: { thumbnailUrl: string };
        };
      };
      expect(body.job.id).toBe(job.id);
      expect(body.job.steps).toHaveLength(9);
      expect(body.job.outputs.thumbnailUrl).toContain('thumbnail.jpg');
    });

    it.each([randomUUID(), 'not-a-uuid'])('answers 404 for %s', async (id) => {
      const res = await get(`/jobs/${id}`);

      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ message: 'Job not found' });
    });

    it('answers 401 without a token', async () => {
      const job = await insertJob(testDb.db);

      expect((await get(`/jobs/${job.id}`, null)).status).toBe(401);
    });
  });
});
