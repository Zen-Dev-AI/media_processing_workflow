import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { HLS_RENDITIONS } from '@repo/contracts/steps';
import {
  hlsMasterPlaylistKey,
  hlsRenditionPlaylistKey,
  hlsRenditionPrefix,
} from '@repo/contracts/uploads';
import {
  OUTPUT_STORAGE,
  type OutputStorage,
} from '../storage/output-storage.js';
import { JobsService, OUTPUT_LINK_TTL_SECONDS } from './jobs.service.js';

export const PLAYLIST_NOT_FOUND_MESSAGE = 'Playlist not found';

/** A segment URI as the worker writes it: a bare file name. */
const SEGMENT_FILE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/**
 * Serves a job's HLS playlists (add-processing-pipeline design D7). The
 * master playlist is returned as stored: its entries are relative, so a
 * player resolves them to the rendition route. A rendition playlist has each
 * segment line replaced with a signed link, because a player resolving a
 * relative segment URI would drop a signature. Availability comes from the
 * step records, so a missing playlist is a 404 without asking storage.
 */
@Injectable()
export class HlsPlaylistsService {
  constructor(
    private readonly jobs: JobsService,
    @Inject(OUTPUT_STORAGE) private readonly outputs: OutputStorage,
  ) {}

  async master(jobId: string): Promise<string> {
    await this.requireStream(jobId);
    return this.outputs.readText(hlsMasterPlaylistKey(jobId));
  }

  async rendition(jobId: string, renditionName: string): Promise<string> {
    const succeeded = await this.requireStream(jobId);
    const rendition = HLS_RENDITIONS.find((r) => r.name === renditionName);
    if (!rendition || !succeeded.has(rendition.step)) {
      throw new NotFoundException(PLAYLIST_NOT_FOUND_MESSAGE);
    }
    const playlist = await this.outputs.readText(
      hlsRenditionPlaylistKey(jobId, rendition.name),
    );
    return this.signSegments(
      playlist,
      hlsRenditionPrefix(jobId, rendition.name),
    );
  }

  /** The job's succeeded steps; 404 unless its master playlist was made. */
  private async requireStream(jobId: string): Promise<Set<string>> {
    const { steps } = await this.jobs.findWithSteps(jobId);
    const succeeded = new Set<string>(
      steps.filter((s) => s.status === 'succeeded').map((s) => s.name),
    );
    if (!succeeded.has('hls_playlist')) {
      throw new NotFoundException(PLAYLIST_NOT_FOUND_MESSAGE);
    }
    return succeeded;
  }

  /** Replaces each URI line with a signed link; tags and comments stay. */
  private async signSegments(playlist: string, prefix: string) {
    const lines = playlist.split('\n');
    const signed = await Promise.all(
      lines.map(async (line) => {
        const uri = line.trim();
        if (uri === '' || uri.startsWith('#')) return line;
        if (!SEGMENT_FILE.test(uri)) {
          throw new Error(`Unexpected segment URI in ${prefix}: ${uri}`);
        }
        return this.outputs.signReadUrl(
          `${prefix}${uri}`,
          OUTPUT_LINK_TTL_SECONDS,
        );
      }),
    );
    return signed.join('\n');
  }
}
