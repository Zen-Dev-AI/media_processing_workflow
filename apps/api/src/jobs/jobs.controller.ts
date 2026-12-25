import { CurrentUser } from '@nestjs/authentication';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  SerializeOptions,
} from '@nestjs/common';
import type { CurrentUser as User } from '@repo/contracts/auth';
import {
  type JobDetailResponse,
  JobDetailResponseSchema,
  type JobListQuery,
  JobListQuerySchema,
  type JobListResponse,
  JobListResponseSchema,
  type ReviewRequest,
  ReviewRequestSchema,
} from '@repo/contracts/jobs';
import type { Response } from 'express';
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
  @SerializeOptions({ schema: JobListResponseSchema })
  async list(
    @Query({ schema: JobListQuerySchema }) query: JobListQuery,
  ): Promise<JobListResponse> {
    return this.jobsService.list(query);
  }

  // No ParseUUIDPipe: a malformed id gets 404 like an unknown one (D8).
  @Get(':id')
  @SerializeOptions({ schema: JobDetailResponseSchema })
  async get(@Param('id') id: string): Promise<JobDetailResponse> {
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

  /**
   * Approve or reject a job's outputs (design D13). 202 while the decision is
   * accepted but not recorded yet (confirm-accepted-reviews D3).
   */
  @Post(':id/review')
  @HttpCode(200)
  @SerializeOptions({ schema: JobDetailResponseSchema })
  async review(
    @Param('id') id: string,
    @Body({ schema: ReviewRequestSchema }) body: ReviewRequest,
    @CurrentUser() user: User,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JobDetailResponse> {
    const { outcome, response } = await this.jobsService.review(
      id,
      body,
      user.id,
    );
    if (outcome === 'accepted') res.status(HttpStatus.ACCEPTED);
    return response;
  }
}
