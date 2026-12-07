import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { vi } from 'vitest';
import { DRIZZLE_DB } from '../db/database.module.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  const execute = vi.fn();

  async function createController(): Promise<HealthController> {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: DRIZZLE_DB,
          useValue: { execute },
        },
      ],
    }).compile();

    return moduleRef.get(HealthController);
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns ok status on liveness check', async () => {
    const controller = await createController();
    expect(controller.check()).toEqual({ status: 'ok' });
  });

  it('returns db up on readiness check when database responds', async () => {
    execute.mockResolvedValue([{ '?column?': 1 }]);
    const controller = await createController();

    await expect(controller.ready()).resolves.toEqual({
      status: 'ok',
      db: 'up',
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('throws ServiceUnavailableException when database ping fails', async () => {
    execute.mockRejectedValue(new Error('connection refused'));
    const controller = await createController();

    await expect(controller.ready()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});
