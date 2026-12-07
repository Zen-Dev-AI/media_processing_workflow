import {
  DeleteTodoResponseSchema,
  TodoListResponseSchema,
  TodoResponseSchema,
} from '@repo/contracts/todos';
import { expect, test } from '../fixtures/db.fixture.js';
import { API_URL } from '../setup/env.js';

test.describe('Todos CRUD vertical slice', () => {
  test.beforeEach(async ({ resetDb }) => {
    await resetDb();
  });

  test('creates, toggles, edits, persists on reload, and deletes a todo', async ({
    page,
  }) => {
    await page.goto('/todos');
    await expect(page.getByTestId('empty-todos')).toBeVisible();

    // Create a todo via TanStack Form
    await page.getByLabel('Title').fill('Ship monorepo starter');
    await page
      .getByLabel('Description (optional)')
      .fill('Verify React Query + TanStack Form CRUD');
    await page.getByRole('button', { name: 'Add Todo' }).click();

    await expect(page.getByText('Ship monorepo starter')).toBeVisible();
    await expect(
      page.getByText('Verify React Query + TanStack Form CRUD'),
    ).toBeVisible();

    // Toggle completed
    const checkbox = page.getByRole('checkbox', {
      name: /Ship monorepo starter/i,
    });
    await checkbox.check();
    await expect(checkbox).toBeChecked();

    // Edit todo
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Edit Title').fill('Shipped monorepo starter');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Shipped monorepo starter')).toBeVisible();

    // Reload to confirm persistence
    await page.reload();
    await expect(page.getByText('Shipped monorepo starter')).toBeVisible();

    // Delete todo
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('empty-todos')).toBeVisible();
  });

  test('validates Todos API CRUD endpoints against @repo/contracts schemas', async ({
    request,
  }) => {
    const createRes = await request.post(`${API_URL}/todos`, {
      data: { title: 'First task', description: 'Details here' },
    });
    expect(createRes.status()).toBe(201);
    const { todo: created } = TodoResponseSchema.parse(await createRes.json());
    expect(created.title).toBe('First task');
    expect(created.completed).toBe(false);

    const listRes = await request.get(`${API_URL}/todos`);
    expect(listRes.status()).toBe(200);
    const list = TodoListResponseSchema.parse(await listRes.json());
    expect(list.todos).toHaveLength(1);

    const patchRes = await request.patch(`${API_URL}/todos/${created.id}`, {
      data: { completed: true, title: 'Updated task' },
    });
    expect(patchRes.status()).toBe(200);
    const { todo: updated } = TodoResponseSchema.parse(await patchRes.json());
    expect(updated.completed).toBe(true);
    expect(updated.title).toBe('Updated task');

    const deleteRes = await request.delete(`${API_URL}/todos/${created.id}`);
    expect(deleteRes.status()).toBe(200);
    const deleted = DeleteTodoResponseSchema.parse(await deleteRes.json());
    expect(deleted.success).toBe(true);
    expect(deleted.id).toBe(created.id);
  });
});
