import {
  JobDetailResponseSchema,
  JobListQuerySchema,
  JobListResponseSchema,
  ReviewRequestSchema,
} from '@repo/contracts/jobs';
import { createZodDto } from 'nestjs-zod';

export class JobListQueryDto extends createZodDto(JobListQuerySchema) {}
export class JobListResponseDto extends createZodDto(JobListResponseSchema) {}
export class JobDetailResponseDto extends createZodDto(
  JobDetailResponseSchema,
) {}
export class ReviewRequestDto extends createZodDto(ReviewRequestSchema) {}
