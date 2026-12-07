import { z } from 'zod';

export const TodoSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1).max(200),
  description: z.string().max(1000).nullable(),
  completed: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Todo = z.infer<typeof TodoSchema>;

export const CreateTodoRequestSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  description: z.string().trim().max(1000).optional(),
});
export type CreateTodoRequest = z.infer<typeof CreateTodoRequestSchema>;

export const UpdateTodoRequestSchema = z
  .object({
    title: z.string().trim().min(1, 'Title is required').max(200).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    completed: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.description !== undefined ||
      data.completed !== undefined,
    { message: 'At least one field must be provided' },
  );
export type UpdateTodoRequest = z.infer<typeof UpdateTodoRequestSchema>;

export const TodoResponseSchema = z.object({
  todo: TodoSchema,
});
export type TodoResponse = z.infer<typeof TodoResponseSchema>;

export const TodoListResponseSchema = z.object({
  todos: z.array(TodoSchema),
});
export type TodoListResponse = z.infer<typeof TodoListResponseSchema>;

export const DeleteTodoResponseSchema = z.object({
  success: z.literal(true),
  id: z.uuid(),
});
export type DeleteTodoResponse = z.infer<typeof DeleteTodoResponseSchema>;
