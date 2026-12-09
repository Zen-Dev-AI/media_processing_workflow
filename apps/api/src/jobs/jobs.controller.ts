import { Controller, Get, Param } from '@nestjs/common';
import { ZodSerializerDto } from 'nestjs-zod';
import { JobDetailResponseDto, JobListResponseDto } from './dto/job.dto.js';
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

  // No ParseUUIDPipe: a malformed id gets 404 like an unknown one (D8).
  @Get(':id')
  @ZodSerializerDto(JobDetailResponseDto)
  async get(@Param('id') id: string): Promise<JobDetailResponseDto> {
    return this.jobsService.get(id);
  }
}
