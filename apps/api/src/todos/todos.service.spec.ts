import { NotFoundException } from '@nestjs/common';
import type { Database } from '@repo/db';
import { vi } from 'vitest';
import { createMockTodoRecord } from './todos.factory.js';
import { TodosService } from './todos.service.js';

function createMockDb() {
  const orderBy = vi.fn();
  const limit = vi.fn();
  const selectWhere = vi.fn(() => ({ limit }));
  const from = vi.fn(() => ({ orderBy, where: selectWhere }));
  const select = vi.fn(() => ({ from }));

  const insertReturning = vi.fn();
  const values = vi.fn(() => ({ returning: insertReturning }));
  const insert = vi.fn(() => ({ values }));

  const updateReturning = vi.fn();
  const updateWhere = vi.fn(() => ({ returning: updateReturning }));
  const set = vi.fn(() => ({ where: updateWhere }));
  const update = vi.fn(() => ({ set }));

  const deleteReturning = vi.fn();
  const deleteWhere = vi.fn(() => ({ returning: deleteReturning }));
  const del = vi.fn(() => ({ where: deleteWhere }));

  return {
    db: { select, insert, update, delete: del } as unknown as Database,
    mocks: {
      orderBy,
      limit,
      values,
      insertReturning,
      set,
      updateReturning,
      deleteReturning,
    },
  };
}

describe('TodosService', () => {
  it('lists todos with ISO-serialized timestamps', async () => {
    const { db, mocks } = createMockDb();
    const record = createMockTodoRecord();
    mocks.orderBy.mockResolvedValue([record]);

    const service = new TodosService(db);
    const result = await service.list();

    expect(result.todos).toEqual([
      {
        id: record.id,
        title: record.title,
        description: record.description,
        completed: record.completed,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
  });

  it('throws NotFoundException when getById finds no matching todo', async () => {
    const { db, mocks } = createMockDb();
    mocks.limit.mockResolvedValue([]);

    const service = new TodosService(db);
    await expect(service.getById('missing-id')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('normalizes empty description to null on create', async () => {
    const { db, mocks } = createMockDb();
    const created = createMockTodoRecord({
      title: 'Buy milk',
      description: null,
    });
    mocks.insertReturning.mockResolvedValue([created]);

    const service = new TodosService(db);
    const result = await service.create({
      title: 'Buy milk',
      description: '',
    });

    expect(mocks.values).toHaveBeenCalledWith({
      title: 'Buy milk',
      description: null,
    });
    expect(result.todo.description).toBeNull();
  });

  it('throws NotFoundException when update matches no row', async () => {
    const { db, mocks } = createMockDb();
    mocks.updateReturning.mockResolvedValue([]);

    const service = new TodosService(db);
    await expect(
      service.update('missing-id', { completed: true }),
    ).rejects.toThrow(NotFoundException);
  });

  it('removes a todo and returns success with its id', async () => {
    const { db, mocks } = createMockDb();
    const todoId = '22222222-2222-4222-8222-222222222222';
    mocks.deleteReturning.mockResolvedValue([{ id: todoId }]);

    const service = new TodosService(db);
    const result = await service.remove(todoId);

    expect(result).toEqual({ success: true, id: todoId });
  });

  it('throws NotFoundException when remove matches no row', async () => {
    const { db, mocks } = createMockDb();
    mocks.deleteReturning.mockResolvedValue([]);

    const service = new TodosService(db);
    await expect(service.remove('missing-id')).rejects.toThrow(
      NotFoundException,
    );
  });
});
