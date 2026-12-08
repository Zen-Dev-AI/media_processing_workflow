import {
  CreateUploadRequestSchema,
  CreateUploadResponseSchema,
} from '@repo/contracts/uploads';
import { createZodDto } from 'nestjs-zod';

export class CreateUploadDto extends createZodDto(CreateUploadRequestSchema) {}
export class CreateUploadResponseDto extends createZodDto(
  CreateUploadResponseSchema,
) {}
