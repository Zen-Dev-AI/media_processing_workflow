import {
  Body,
  Controller,
  HttpCode,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import {
  type CreateUploadRequest,
  CreateUploadRequestSchema,
  type CreateUploadResponse,
  CreateUploadResponseSchema,
} from '@repo/contracts/uploads';
import { UploadsService } from './uploads.service.js';

@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploadsService: UploadsService) {}

  @Post()
  @HttpCode(201)
  @SerializeOptions({ schema: CreateUploadResponseSchema })
  async create(
    @Body({ schema: CreateUploadRequestSchema }) body: CreateUploadRequest,
  ): Promise<CreateUploadResponse> {
    return this.uploadsService.create(body);
  }
}
