import { CurrentUser } from '@nestjs/authentication';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import type { CurrentUser as User } from '@repo/contracts/auth';
import { ZodSerializerDto } from 'nestjs-zod';
import {
  JobDetailResponseDto,
  JobListQueryDto,
  JobListResponseDto,
  ReviewRequestDto,
} from './dto/job.dto.js';
import { HlsPlaylistsService } from './hls-playlists.service.js';
import { JobsService } from './jobs.service.js';

const HLS_PLAYLIST_TYPE = 'application/vnd.apple.mpegurl';

/** Jobs are created from finished uploads (see IngestionModule), not here. */
@Controller('jobs')
export class JobsController {
  constructor(
    private readonly jobsService: JobsService,
    private readonly playlists: HlsPlaylistsService,
  ) {}

  @Get()
  @ZodSerializerDto(JobListResponseDto)
  async list(@Query() query: JobListQueryDto): Promise<JobListResponseDto> {
    return this.jobsService.list(query);
  }

  // No ParseUUIDPipe: a malformed id gets 404 like an unknown one (D8).
  @Get(':id')
  @ZodSerializerDto(JobDetailResponseDto)
  async get(@Param('id') id: string): Promise<JobDetailResponseDto> {
    return this.jobsService.get(id);
  }

  // Playlists hold signed links, so they are never cached (design D7).
  @Get(':id/hls/master.m3u8')
  @Header('Content-Type', HLS_PLAYLIST_TYPE)
  @Header('Cache-Control', 'no-store')
  async hlsMaster(@Param('id') id: string): Promise<string> {
    return this.playlists.master(id);
  }

  @Get(':id/hls/:rendition/index.m3u8')
  @Header('Content-Type', HLS_PLAYLIST_TYPE)
  @Header('Cache-Control', 'no-store')
  async hlsRendition(
    @Param('id') id: string,
    @Param('rendition') rendition: string,
  ): Promise<string> {
    return this.playlists.rendition(id, rendition);
  }

  /** Approve or reject a job's outputs (design D13). */
  @Post(':id/review')
  @HttpCode(200)
  @ZodSerializerDto(JobDetailResponseDto)
  async review(
    @Param('id') id: string,
    @Body() body: ReviewRequestDto,
    @CurrentUser() user: User,
  ): Promise<JobDetailResponseDto> {
    return this.jobsService.review(id, body, user.id);
  }
}
