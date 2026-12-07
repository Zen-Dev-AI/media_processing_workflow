import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  CreateTodoRequest,
  Todo,
  UpdateTodoRequest,
} from '@repo/contracts/todos';
import { type Database, desc, eq, type TodoRecord, todos } from '@repo/db';
import { DRIZZLE_DB } from '../db/database.module.js';

@Injectable()
export class TodosService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Database) {}

  async list(): Promise<{ todos: Todo[] }> {
    const rows = await this.db
      .select()
      .from(todos)
      .orderBy(desc(todos.createdAt));

    return { todos: rows.map((row) => this.toTodo(row)) };
  }

  async getById(id: string): Promise<{ todo: Todo }> {
    const [row] = await this.db
      .select()
      .from(todos)
      .where(eq(todos.id, id))
      .limit(1);

    if (!row) {
      throw new NotFoundException('Todo not found');
    }

    return { todo: this.toTodo(row) };
  }

  async create(input: CreateTodoRequest): Promise<{ todo: Todo }> {
    const normalizedDescription =
      input.description !== undefined && input.description.length > 0
        ? input.description
        : null;

    const [created] = await this.db
      .insert(todos)
      .values({
        title: input.title,
        description: normalizedDescription,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create todo');
    }

    return { todo: this.toTodo(created) };
  }

  async update(id: string, input: UpdateTodoRequest): Promise<{ todo: Todo }> {
    const updates: Partial<typeof todos.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (input.title !== undefined) {
      updates.title = input.title;
    }
    if (input.description !== undefined) {
      updates.description =
        input.description !== null && input.description.length > 0
          ? input.description
          : null;
    }
    if (input.completed !== undefined) {
      updates.completed = input.completed;
    }

    const [updated] = await this.db
      .update(todos)
      .set(updates)
      .where(eq(todos.id, id))
      .returning();

    if (!updated) {
      throw new NotFoundException('Todo not found');
    }

    return { todo: this.toTodo(updated) };
  }

  async remove(id: string): Promise<{ success: true; id: string }> {
    const [deleted] = await this.db
      .delete(todos)
      .where(eq(todos.id, id))
      .returning({ id: todos.id });

    if (!deleted) {
      throw new NotFoundException('Todo not found');
    }

    return { success: true, id: deleted.id };
  }

  private toTodo(record: TodoRecord): Todo {
    return {
      id: record.id,
      title: record.title,
      description: record.description,
      completed: record.completed,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
