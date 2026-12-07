import {
  type CreateTodoRequest,
  DeleteTodoResponseSchema,
  type Todo,
  TodoListResponseSchema,
  TodoResponseSchema,
  type UpdateTodoRequest,
} from '@repo/contracts/todos';
import { queryOptions } from '@tanstack/react-query';
import { api } from './client';

// Responses are parsed against @repo/contracts so contract drift fails loudly.
// Request bodies are typed by the contracts and validated by the API.

export const todoKeys = {
  all: ['todos'] as const,
  list: () => [...todoKeys.all, 'list'] as const,
};

export async function listTodos(): Promise<Todo[]> {
  const data = await api.get('todos').json();
  return TodoListResponseSchema.parse(data).todos;
}

export async function createTodo(input: CreateTodoRequest): Promise<Todo> {
  const data = await api.post('todos', { json: input }).json();
  return TodoResponseSchema.parse(data).todo;
}

export async function updateTodo(
  id: string,
  input: UpdateTodoRequest,
): Promise<Todo> {
  const data = await api.patch(`todos/${id}`, { json: input }).json();
  return TodoResponseSchema.parse(data).todo;
}

export async function deleteTodo(id: string): Promise<void> {
  const data = await api.delete(`todos/${id}`).json();
  DeleteTodoResponseSchema.parse(data);
}

export const todosQueryOptions = () =>
  queryOptions({ queryKey: todoKeys.list(), queryFn: listTodos });
