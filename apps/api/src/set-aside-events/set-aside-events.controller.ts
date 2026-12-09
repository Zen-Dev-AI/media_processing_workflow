import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { SetAsideEventsResponseSchema } from '@repo/contracts/uploads';
import { createZodDto, ZodSerializerDto } from 'nestjs-zod';
import { SetAsideEventsService } from './set-aside-events.service.js';

export class SetAsideEventsResponseDto extends createZodDto(
  SetAsideEventsResponseSchema,
) {}

/** Upload events set aside in the dead-letter queue (design D11). */
@Controller('ingestion/set-aside-events')
export class SetAsideEventsController {
  constructor(private readonly service: SetAsideEventsService) {}

  @Get()
  @ZodSerializerDto(SetAsideEventsResponseDto)
  async list(): Promise<SetAsideEventsResponseDto> {
    return this.service.list();
  }

  /** Starts moving every set-aside event back; 409 while a move runs. */
  @Post('redrive')
  @HttpCode(202)
  async redrive(): Promise<void> {
    await this.service.redrive();
  }
}
