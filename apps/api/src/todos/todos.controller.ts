import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ZodSerializerDto } from 'nestjs-zod';
import {
  CreateTodoDto,
  DeleteTodoResponseDto,
  TodoListResponseDto,
  TodoResponseDto,
  UpdateTodoDto,
} from './dto/todo.dto.js';
import { TodosService } from './todos.service.js';

@Controller('todos')
export class TodosController {
  constructor(private readonly todosService: TodosService) {}

  @Get()
  @ZodSerializerDto(TodoListResponseDto)
  async list(): Promise<TodoListResponseDto> {
    return this.todosService.list();
  }

  @Get(':id')
  @ZodSerializerDto(TodoResponseDto)
  async getById(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TodoResponseDto> {
    return this.todosService.getById(id);
  }

  @Post()
  @ZodSerializerDto(TodoResponseDto)
  async create(@Body() dto: CreateTodoDto): Promise<TodoResponseDto> {
    return this.todosService.create(dto);
  }

  @Patch(':id')
  @ZodSerializerDto(TodoResponseDto)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTodoDto,
  ): Promise<TodoResponseDto> {
    return this.todosService.update(id, dto);
  }

  @Delete(':id')
  @ZodSerializerDto(DeleteTodoResponseDto)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<DeleteTodoResponseDto> {
    return this.todosService.remove(id);
  }
}
