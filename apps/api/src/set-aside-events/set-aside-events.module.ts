import { Module } from '@nestjs/common';
import { AwsModule } from '../aws/aws.module.js';
import { SET_ASIDE_EVENT_QUEUE } from './set-aside-event-queue.js';
import { SetAsideEventsController } from './set-aside-events.controller.js';
import { SetAsideEventsService } from './set-aside-events.service.js';
import { SqsSetAsideEventQueue } from './sqs-set-aside-event-queue.js';

/** Viewing and redriving set-aside upload events (design D11). */
@Module({
  imports: [AwsModule],
  controllers: [SetAsideEventsController],
  providers: [
    SetAsideEventsService,
    { provide: SET_ASIDE_EVENT_QUEUE, useClass: SqsSetAsideEventQueue },
  ],
})
export class SetAsideEventsModule {}
