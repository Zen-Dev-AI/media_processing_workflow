import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MediaMetadata } from '@repo/contracts/uploads';
import type { EnvConfig } from '../config/env.schema.js';
import { ACCEPTED_FORMAT_ARGS } from './accepted-formats.js';
import {
  FfprobeOutputSchema,
  summarizeFfprobeOutput,
} from './ffprobe-output.js';
import {
  type MediaProbe,
  UNACCEPTED_FORMAT_MESSAGE,
  UnsupportedMediaError,
} from './media-probe.js';

const execFileAsync = promisify(execFile);

export const FFPROBE_TIMEOUT_MS = 60_000;
const FFPROBE_MAX_BUFFER = 10 * 1024 * 1024;

/** What ffprobe prints when the input is not a format it can read. */
const INVALID_DATA = 'Invalid data found when processing input';
/** What it prints when `-format_whitelist` refuses the format. */
const FORMAT_REFUSED = 'Format not on whitelist';

/** Result of running ffprobe; failures carry exec's error fields. */
export interface FfprobeRun {
  stdout: string;
  stderr: string;
}

interface ExecError extends Error {
  code?: number | string;
  killed?: boolean;
  signal?: string | null;
  stderr?: string;
}

/**
 * Reads media metadata by running ffprobe on a signed URL (design D9).
 * ffprobe fetches only what it needs through HTTP range requests, so nothing
 * is downloaded to disk.
 */
@Injectable()
export class FfprobeMediaProbe implements MediaProbe, OnApplicationBootstrap {
  private readonly logger = new Logger(FfprobeMediaProbe.name);
  private readonly ffprobePath: string;

  constructor(config: ConfigService<EnvConfig, true>) {
    this.ffprobePath = config.get('FFPROBE_PATH', { infer: true });
  }

  /** Fails startup, not the first job, when ffprobe is missing. */
  async onApplicationBootstrap(): Promise<void> {
    let version: string;
    try {
      ({ stdout: version } = await this.run(['-version'], 10_000));
    } catch {
      throw new Error(this.notFoundMessage());
    }
    this.logger.log(`Using ${version.split(/\r?\n/, 1)[0]}`);
  }

  async probe(url: string): Promise<MediaMetadata> {
    let stdout: string;
    try {
      ({ stdout } = await this.run(
        [
          '-v',
          'error',
          // A crafted file (e.g. a playlist) must not make ffprobe open other
          // files or URLs.
          ...ACCEPTED_FORMAT_ARGS,
          '-protocol_whitelist',
          'http,https,tcp,tls',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          url,
        ],
        FFPROBE_TIMEOUT_MS,
      ));
    } catch (err) {
      throw this.toProbeError(err as ExecError, url);
    }

    const parsed = FfprobeOutputSchema.safeParse(safeJsonParse(stdout));
    if (!parsed.success) {
      throw new Error('ffprobe returned output that could not be read');
    }
    const metadata = summarizeFfprobeOutput(parsed.data);
    if (!metadata) {
      throw new UnsupportedMediaError();
    }
    return metadata;
  }

  /** Runs ffprobe without a shell, so the URL is never shell-interpreted. */
  protected run(args: string[], timeout: number): Promise<FfprobeRun> {
    return execFileAsync(this.ffprobePath, args, {
      timeout,
      maxBuffer: FFPROBE_MAX_BUFFER,
      windowsHide: true,
    });
  }

  /**
   * Unreadable input is permanent (UnsupportedMedia); anything else, such as
   * a missing binary, a timeout or an HTTP error, may pass on retry.
   */
  private toProbeError(err: ExecError, url: string): Error {
    if (err.code === 'ENOENT') {
      return new Error(this.notFoundMessage());
    }
    if (err.killed || err.signal) {
      return new Error(
        `ffprobe timed out after ${FFPROBE_TIMEOUT_MS / 1000} s`,
      );
    }
    const stderr = err.stderr ?? '';
    if (stderr.includes(FORMAT_REFUSED)) {
      return new UnsupportedMediaError(UNACCEPTED_FORMAT_MESSAGE);
    }
    if (stderr.includes(INVALID_DATA)) {
      return new UnsupportedMediaError();
    }
    // ffprobe's last line names the failure; drop the signed URL from it.
    const lastLine = stderr
      .split(url)
      .join('source')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1);
    return new Error(`ffprobe failed: ${lastLine ?? `exit code ${err.code}`}`);
  }

  private notFoundMessage(): string {
    return `ffprobe not found at "${this.ffprobePath}": install FFmpeg or set FFPROBE_PATH`;
  }
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
