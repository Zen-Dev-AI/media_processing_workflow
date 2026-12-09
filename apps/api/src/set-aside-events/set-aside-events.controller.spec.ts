import { randomUUID } from 'node:crypto';
import { TokenService } from '@nestjs/authentication';
import type { INestApplication } from '@nestjs/common';
import { createTestDb, type TestDb } from '@repo/db/testing';
import { vi } from 'vitest';
import { createAuthTestApp } from '../auth/auth-test-app.factory.js';
import { UsersRepository } from '../auth/users.repository.js';
import {
  MoveInProgressError,
  SET_ASIDE_EVENT_QUEUE,
} from './set-aside-event-queue.js';
import { SetAsideEventsController } from './set-aside-events.controller.js';
import { SetAsideEventsService } from './set-aside-events.service.js';

// Over real HTTP behind the real authentication guard, with a fake queue.
describe('SetAsideEventsController', () => {
  let testDb: TestDb;
  let app: INestApplication;
  let baseUrl: string;
  let authorization: string;
  const queue = {
    count: vi.fn(),
    peek: vi.fn(),
    latestMove: vi.fn(),
    startRedrive: vi.fn(),
  };

  beforeAll(async () => {
    testDb = await createTestDb();
    ({ app, baseUrl } = await createAuthTestApp(testDb, {
      controllers: [SetAsideEventsController],
      providers: [
        SetAsideEventsService,
        { provide: SET_ASIDE_EVENT_QUEUE, useValue: queue },
      ],
    }));
  });

  afterAll(async () => {
    await app.close();
    await testDb.close();
  });

  beforeEach(async () => {
    vi.resetAllMocks();
    await testDb.reset();
    const user = await app
      .get(UsersRepository)
      .create(`${randomUUID()}@example.com`, 'hash');
    const { accessToken } = await app.get(TokenService).issue(user.id);
    authorization = `Bearer ${accessToken}`;
  });

  const call = (method: string, path: string, auth: string | null) =>
    fetch(`${baseUrl}/ingestion/set-aside-events${path}`, {
      method,
      headers: auth ? { authorization: auth } : {},
    });

  const EVENT = {
    messageId: 'm1',
    uploadKey: `uploads/${randomUUID()}`,
    firstReceivedAt: '2026-01-01T00:00:00.000Z',
    receiveCount: 11,
  };

  it('lists the count, up to 10 events and the latest move', async () => {
    queue.count.mockResolvedValue(12);
    queue.peek.mockResolvedValue([EVENT]);
    queue.latestMove.mockResolvedValue({ status: 'completed', movedCount: 3 });

    const res = await call('GET', '', authorization);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      count: 12,
      events: [EVENT],
      move: { status: 'completed', movedCount: 3 },
    });
    expect(queue.peek).toHaveBeenCalledWith(10);
  });

  it('answers a count of 0 and no events without peeking when nothing is set aside', async () => {
    queue.count.mockResolvedValue(0);
    queue.latestMove.mockResolvedValue(null);

    const res = await call('GET', '', authorization);

    expect(await res.json()).toEqual({ count: 0, events: [], move: null });
    expect(queue.peek).not.toHaveBeenCalled();
  });

  it('starts a redrive with 202', async () => {
    queue.startRedrive.mockResolvedValue(undefined);

    const res = await call('POST', '/redrive', authorization);

    expect(res.status).toBe(202);
    expect(queue.startRedrive).toHaveBeenCalledTimes(1);
  });

  it('answers 409 while a move is running', async () => {
    queue.startRedrive.mockRejectedValue(new MoveInProgressError());

    const res = await call('POST', '/redrive', authorization);

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      message: 'Set-aside events are already being moved back',
    });
  });

  it.each([
    ['GET', ''],
    ['POST', '/redrive'],
  ])('answers 401 to %s without a token', async (method, path) => {
    expect((await call(method, path, null)).status).toBe(401);
    expect(queue.count).not.toHaveBeenCalled();
    expect(queue.startRedrive).not.toHaveBeenCalled();
  });
});
