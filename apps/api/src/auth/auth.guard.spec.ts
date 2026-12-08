import { createHmac, randomUUID } from 'node:crypto';
import { TokenService } from '@nestjs/authentication';
import {
  Global,
  type INestApplication,
  Injectable,
  Module,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { ZodValidationPipe } from 'nestjs-zod';
import { vi } from 'vitest';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter.js';
import { validateEnv } from '../config/env.schema.js';
import { DRIZZLE_DB } from '../db/database.module.js';
import { HealthController } from '../health/health.controller.js';
import { JobsController } from '../jobs/jobs.controller.js';
import { JobsService } from '../jobs/jobs.service.js';
import { UploadsController } from '../uploads/uploads.controller.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { AuthModule } from './auth.module.js';
import { UsersRepository } from './users.repository.js';

const SECRET = 'test-secret-that-is-at-least-32-bytes-long';

const env = {
  NODE_ENV: 'test',
  INGEST_BUCKET: 'ingest-bucket',
  INGEST_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/000000000000/q',
  JWT_SECRET: SECRET,
};

// Stands in for the ingestion consumer: a provider that starts on bootstrap
// in the same app as the global authentication guard.
let consumerStarts = 0;
@Injectable()
class FakeIngestionConsumer implements OnApplicationBootstrap {
  onApplicationBootstrap(): void {
    consumerStarts += 1;
  }
}

// Every route behind the package's global guard (add-authentication D6),
// over real HTTP, with the real auth module on PGlite. The jobs and uploads
// services are stubbed: this checks who gets in, not what the routes do.
describe('authentication guard', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;
  let tokens: TokenService;
  let users: UsersRepository;
  const list = vi.fn();
  const create = vi.fn();

  beforeAll(async () => {
    testDb = await createTestDb();

    @Global()
    @Module({
      providers: [{ provide: DRIZZLE_DB, useValue: testDb.db }],
      exports: [DRIZZLE_DB],
    })
    class TestDatabaseModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          // The test env only, never the process's or apps/api/.env.
          validate: () => validateEnv(env),
        }),
        TestDatabaseModule,
        AuthModule,
      ],
      controllers: [HealthController, JobsController, UploadsController],
      providers: [
        { provide: JobsService, useValue: { list } },
        { provide: UploadsService, useValue: { create } },
        FakeIngestionConsumer,
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        { provide: APP_PIPE, useClass: ZodValidationPipe },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    tokens = app.get(TokenService);
    users = app.get(UsersRepository);
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await testDb.reset();
    list.mockResolvedValue({ jobs: [] });
    create.mockResolvedValue({
      jobId: randomUUID(),
      url: 'https://ingest.example/upload',
      fields: {},
      expiresAt: new Date().toISOString(),
    });
  });

  async function signedIn(): Promise<{ id: string; accessToken: string }> {
    const user = await users.create(`${randomUUID()}@example.com`, 'hash');
    const { accessToken } = await tokens.issue(user.id);
    return { id: user.id, accessToken };
  }

  const getJobs = (authorization?: string) =>
    fetch(`${baseUrl}/jobs`, {
      headers: authorization ? { authorization } : {},
    });

  const postUpload = (authorization?: string) =>
    fetch(`${baseUrl}/uploads`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(authorization && { authorization }),
      },
      body: JSON.stringify({
        filename: 'clip.mp4',
        contentType: 'video/mp4',
        sizeBytes: 1000,
      }),
    });

  describe.each([
    ['GET /jobs', getJobs],
    ['POST /uploads', postUpload],
  ])('%s', (_route, call) => {
    it('answers 401 without a token', async () => {
      const res = await call();
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
    });

    it('answers 401 with an expired token', async () => {
      const { accessToken } = await signedIn();
      const res = await call(`Bearer ${resign(accessToken, { exp: 1 })}`);
      expect(res.status).toBe(401);
    });

    it('answers 401 with a tampered token', async () => {
      const { accessToken } = await signedIn();
      const res = await call(`Bearer ${tamper(accessToken)}`);
      expect(res.status).toBe(401);
    });

    it('answers 401 with a token signed by another secret', async () => {
      const { accessToken } = await signedIn();
      const res = await call(
        `Bearer ${resign(accessToken, {}, 'another-secret-that-is-32-bytes-long!!')}`,
      );
      expect(res.status).toBe(401);
    });

    it('accepts a token re-signed unchanged (control for the cases above)', async () => {
      const { accessToken } = await signedIn();
      expect((await call(`Bearer ${resign(accessToken, {})}`)).ok).toBe(true);
    });

    it('answers 401 for a user that no longer exists', async () => {
      const { accessToken } = await signedIn();
      await testDb.reset();
      expect((await call(`Bearer ${accessToken}`)).status).toBe(401);
    });

    it('succeeds with a valid token', async () => {
      const { accessToken } = await signedIn();
      const res = await call(`Bearer ${accessToken}`);
      expect(res.ok).toBe(true);
    });
  });

  it('answers 401 in the API error format', async () => {
    const res = await getJobs();
    expect(await res.json()).toMatchObject({
      statusCode: 401,
      message: expect.any(String),
    });
    expect(list).not.toHaveBeenCalled();
  });

  it('keeps GET /health public', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('GET /auth/me returns the signed-in user', async () => {
    const { id, accessToken } = await signedIn();
    const res = await fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      id,
      email: expect.stringMatching(/@example\.com$/),
    });
  });

  it('GET /auth/me answers 401 without a token', async () => {
    expect((await fetch(`${baseUrl}/auth/me`)).status).toBe(401);
  });

  it('still runs bootstrap hooks (where the ingestion consumer starts)', () => {
    expect(consumerStarts).toBe(1);
  });
});

/** The token with `claims` changed, signed again (by `secret`). */
function resign(
  token: string,
  claims: Record<string, unknown>,
  secret = SECRET,
): string {
  const [header, payload] = token.split('.') as [string, string];
  const body = {
    ...JSON.parse(Buffer.from(payload, 'base64url').toString()),
    ...claims,
  };
  const encoded = Buffer.from(JSON.stringify(body)).toString('base64url');
  const signature = createHmac('sha256', secret)
    .update(`${header}.${encoded}`)
    .digest('base64url');
  return `${header}.${encoded}.${signature}`;
}

/** The token with a different `sub` and the original signature. */
function tamper(token: string): string {
  const [header, payload, signature] = token.split('.') as [
    string,
    string,
    string,
  ];
  const body = JSON.parse(Buffer.from(payload, 'base64url').toString());
  body.sub = randomUUID();
  const encoded = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${header}.${encoded}.${signature}`;
}
