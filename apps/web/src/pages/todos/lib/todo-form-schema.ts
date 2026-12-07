import { CreateTodoRequestSchema } from '@repo/contracts/todos';
import { z } from 'zod';

/** Form-side shape: description is always a string in the inputs, '' meaning none. */
export const TodoFormSchema = CreateTodoRequestSchema.extend({
  description: z.string().trim().max(1000),
});

export type TodoFormValues = z.infer<typeof TodoFormSchema>;
