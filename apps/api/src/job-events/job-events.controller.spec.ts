import { randomUUID } from 'node:crypto';
import { TokenService } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { createAuthTestApp } from '../auth/auth-test-app.factory.js';
import { UsersRepository } from '../auth/users.repository.js';
import { FakeJobChangeFeed } from './fake-job-change-feed.factory.js';
import { JOB_CHANGE_FEED } from './job-change-feed.js';
import { JobEventStreams } from './job-event-streams.js';
import {
  JobEventsController,
  TOO_MANY_STREAMS_MESSAGE,
} from './job-events.controller.js';

const JOB_ID = '0b9f3c1e-5a8d-4c2b-9e7f-1a2b3c4d5e6f';

// Over real HTTP behind the real authentication guard, with a fake feed.
describe('JobEventsController', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;
  let authorization: string;
  const feed = new FakeJobChangeFeed();
  const opened: AbortController[] = [];

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      env: { JOB_EVENTS_MAX_STREAMS: '2' },
      controllers: [JobEventsController],
      providers: [
        JobEventStreams,
        { provide: JOB_CHANGE_FEED, useValue: feed },
      ],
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

  afterEach(async () => {
    for (const controller of opened.splice(0)) controller.abort();
    // Let the server see the disconnects and free the slots.
    await vi.waitFor(() => {
      if (app.get(JobEventStreams).size > 0) {
        throw new Error('streams are still open');
      }
    });
  });

  async function open(auth: string | null = authorization) {
    const controller = new AbortController();
    opened.push(controller);
    const res = await fetch(`${baseUrl}/job-events`, {
      headers: auth ? { authorization: auth } : {},
      signal: controller.signal,
    });
    return res;
  }

  /** Reads the stream until `text` appears (or the test times out). */
  async function readUntil(res: Response, text: string): Promise<string> {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      received += decoder.decode(value, { stream: true });
    }
    reader.releaseLock();
    return received;
  }

  it('answers 401 without a token', async () => {
    const res = await open(null);

    expect(res.status).toBe(401);
  });

  it('opens an event stream that is not cached or buffered', async () => {
    const res = await open();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(
      'text/event-stream; charset=utf-8',
    );
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
  });

  it('delivers feed events on the open stream, batched per window', async () => {
    const res = await open();
    await readUntil(res, 'retry: 1000');

    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['steps'] });
    feed.emit({ type: 'job-changed', jobId: JOB_ID, parts: ['job'] });

    expect(await readUntil(res, '\n\n')).toBe(
      `event: job-changed\ndata: {"jobId":"${JOB_ID}","parts":["job","steps"]}\n\n`,
    );
  });

  it('answers 503 at the limit, and accepts again once a stream closes', async () => {
    await open();
    await open();

    const refused = await open();
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({
      message: TOO_MANY_STREAMS_MESSAGE,
    });

    opened[0]!.abort();
    await vi.waitFor(() => expect(app.get(JobEventStreams).size).toBe(1));
    expect((await open()).status).toBe(200);
  });
});

// The stream reads the token's verified `exp` (design D7).
describe('JobEventsController with a short-lived token', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      env: { ACCESS_TOKEN_TTL: '2s' },
      controllers: [JobEventsController],
      providers: [
        JobEventStreams,
        { provide: JOB_CHANGE_FEED, useValue: new FakeJobChangeFeed() },
      ],
    }));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  it('ends the stream when the access token expires', async () => {
    const user = await app
      .get(UsersRepository)
      .create(`${randomUUID()}@example.com`, 'hash');
    const { accessToken } = await app.get(TokenService).issue(user.id);
    const started = Date.now();

    const res = await fetch(`${baseUrl}/job-events`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.status).toBe(200);
    await res.text(); // resolves once the server ends the stream

    expect(Date.now() - started).toBeLessThan(4_000);
    expect(app.get(JobEventStreams).size).toBe(0);
  });
});
