import { ScheduleAlreadyRunning, type Client } from '@temporalio/client';
import { vi } from 'vitest';
import {
  reconcileScheduleId,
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
      scheduleId: 'reconcile-jobs-media-processing',
      spec: { intervals: [{ every: '2m' }] },
      action: expect.objectContaining({
        type: 'startWorkflow',
        workflowType: 'reconcileJobs',
        workflowId: 'reconcile-jobs-media-processing',
        taskQueue: 'media-processing',
      }),
      policies: { overlap: 'SKIP' },
    });
  });

  it('updates an existing schedule, keeping its paused state', async () => {
    const { client, update } = fakeClient(async () => {
      throw new ScheduleAlreadyRunning(
        'exists',
        reconcileScheduleId('media-processing'),
      );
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

  it('names the schedule after its task queue, so queues do not share one', () => {
    expect(reconcileScheduleId('media-processing')).toBe(
      'reconcile-jobs-media-processing',
    );
    expect(reconcileScheduleId('media-processing-e2e')).not.toBe(
      reconcileScheduleId('media-processing'),
    );
  });
});
