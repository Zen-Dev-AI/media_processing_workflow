import { Controller, Get } from '@nestjs/common';
import { ZodSerializerDto } from 'nestjs-zod';
import { JobListResponseDto } from './dto/job.dto.js';
import { JobsService } from './jobs.service.js';

/** Jobs are created from finished uploads (see IngestionModule), not here. */
@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  @Get()
  @ZodSerializerDto(JobListResponseDto)
  async list(): Promise<JobListResponseDto> {
    return this.jobsService.list();
  }
}
