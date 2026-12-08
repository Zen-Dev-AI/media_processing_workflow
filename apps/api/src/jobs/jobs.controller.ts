import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ZodSerializerDto } from 'nestjs-zod';
import {
  CreateJobDto,
  JobListResponseDto,
  JobResponseDto,
} from './dto/job.dto.js';
import { JobsService } from './jobs.service.js';

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  @Get()
  @ZodSerializerDto(JobListResponseDto)
  async list(): Promise<JobListResponseDto> {
    return this.jobsService.list();
  }

  @Post()
  @HttpCode(201)
  @ZodSerializerDto(JobResponseDto)
  async create(@Body() body: CreateJobDto): Promise<JobResponseDto> {
    return this.jobsService.create(body);
  }
}
