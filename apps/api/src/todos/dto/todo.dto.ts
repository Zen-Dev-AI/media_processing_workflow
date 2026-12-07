import {
  CreateTodoRequestSchema,
  DeleteTodoResponseSchema,
  TodoListResponseSchema,
  TodoResponseSchema,
  UpdateTodoRequestSchema,
} from '@repo/contracts/todos';
import { createZodDto } from 'nestjs-zod';

export class CreateTodoDto extends createZodDto(CreateTodoRequestSchema) {}
export class UpdateTodoDto extends createZodDto(UpdateTodoRequestSchema) {}
export class TodoResponseDto extends createZodDto(TodoResponseSchema) {}
export class TodoListResponseDto extends createZodDto(TodoListResponseSchema) {}
export class DeleteTodoResponseDto extends createZodDto(
  DeleteTodoResponseSchema,
) {}
