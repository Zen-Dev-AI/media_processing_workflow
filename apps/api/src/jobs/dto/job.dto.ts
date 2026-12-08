import { JobListResponseSchema } from '@repo/contracts/jobs';
import { createZodDto } from 'nestjs-zod';

export class JobListResponseDto extends createZodDto(JobListResponseSchema) {}
