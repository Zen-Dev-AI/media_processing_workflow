import type { TodoRecord } from '@repo/db';

export function createMockTodoRecord(
  overrides: Partial<TodoRecord> = {},
): TodoRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: '22222222-2222-4222-8222-222222222222',
    title: 'Write unit tests',
    description: 'Add Vitest coverage for services',
    completed: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}
