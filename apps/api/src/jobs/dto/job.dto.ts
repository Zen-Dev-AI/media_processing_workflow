import {
  CreateJobRequestSchema,
  JobListResponseSchema,
  JobResponseSchema,
} from '@repo/contracts/jobs';
import { createZodDto } from 'nestjs-zod';

export class CreateJobDto extends createZodDto(CreateJobRequestSchema) {}
export class JobResponseDto extends createZodDto(JobResponseSchema) {}
export class JobListResponseDto extends createZodDto(JobListResponseSchema) {}
