import { ScheduleAlreadyRunning, type Client } from '@temporalio/client';
import { vi } from 'vitest';
import {
  RECONCILE_SCHEDULE_ID,
  upsertReconcileSchedule,
} from './reconcile-schedule.js';

function fakeClient(create: () => Promise<unknown>) {
  const update = vi.fn(async () => {});
  const client = {
    schedule: {
      create: vi.fn(create),
      getHandle: vi.fn(() => ({ update })),
    },
  };
  return {
    client: client as unknown as Client,
    create: client.schedule.create,
    update,
  };
}

describe('upsertReconcileSchedule', () => {
  const options = { taskQueue: 'media-processing', interval: '2m' } as const;

  it('creates the schedule: every interval, reconcileJobs on the main queue, overlaps skipped', async () => {
    const { client, create } = fakeClient(async () => ({}));

    expect(await upsertReconcileSchedule(client, options)).toBe('created');

    expect(create).toHaveBeenCalledWith({
      scheduleId: RECONCILE_SCHEDULE_ID,
      spec: { intervals: [{ every: '2m' }] },
      action: expect.objectContaining({
        type: 'startWorkflow',
        workflowType: 'reconcileJobs',
        taskQueue: 'media-processing',
      }),
      policies: { overlap: 'SKIP' },
    });
  });

  it('updates an existing schedule, keeping its paused state', async () => {
    const { client, update } = fakeClient(async () => {
      throw new ScheduleAlreadyRunning('exists', RECONCILE_SCHEDULE_ID);
    });

    expect(
      await upsertReconcileSchedule(client, { ...options, interval: '30s' }),
    ).toBe('updated');

    const updater = (
      update.mock.calls[0] as unknown as [(p: unknown) => unknown]
    )[0];
    const state = { paused: true, note: 'paused by hand' };
    expect(updater({ state })).toMatchObject({
      spec: { intervals: [{ every: '30s' }] },
      state,
    });
  });

  it('passes on any other error', async () => {
    const { client } = fakeClient(async () => {
      throw new Error('Temporal is down');
    });

    await expect(upsertReconcileSchedule(client, options)).rejects.toThrow(
      'Temporal is down',
    );
  });
});
