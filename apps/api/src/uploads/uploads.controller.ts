import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ZodSerializerDto } from 'nestjs-zod';
import { CreateUploadDto, CreateUploadResponseDto } from './dto/upload.dto.js';
import { UploadsService } from './uploads.service.js';

@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploadsService: UploadsService) {}

  @Post()
  @HttpCode(201)
  @ZodSerializerDto(CreateUploadResponseDto)
  async create(
    @Body() body: CreateUploadDto,
  ): Promise<CreateUploadResponseDto> {
    return this.uploadsService.create(body);
  }
}
