import {
  Controller,
  Get,
  HttpCode,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import {
  type SetAsideEventsResponse,
  SetAsideEventsResponseSchema,
} from '@repo/contracts/uploads';
import { SetAsideEventsService } from './set-aside-events.service.js';

/** Upload events set aside in the dead-letter queue (design D11). */
@Controller('ingestion/set-aside-events')
export class SetAsideEventsController {
  constructor(private readonly service: SetAsideEventsService) {}

  @Get()
  @SerializeOptions({ schema: SetAsideEventsResponseSchema })
  async list(): Promise<SetAsideEventsResponse> {
    return this.service.list();
  }

  /** Starts moving every set-aside event back; 409 while a move runs. */
  @Post('redrive')
  @HttpCode(202)
  async redrive(): Promise<void> {
    await this.service.redrive();
  }
}
