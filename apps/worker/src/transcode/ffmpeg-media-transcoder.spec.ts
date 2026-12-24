import { execFile } from 'node:child_process';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ConfigService } from '@nestjs/config';
import { HLS_RENDITIONS } from '@repo/contracts/steps';
import type { MediaMetadata } from '@repo/contracts/uploads';
import type { EnvConfig } from '../config/env.schema.js';
import { UnsupportedMediaError } from '../probe/media-probe.js';
import { hlsPlaylist } from '../testing/playlists.js';
import { FIXTURES, serveFixtures } from '../testing/serve-fixtures.js';
import { FfmpegMediaTranscoder } from './ffmpeg-media-transcoder.js';
import {
  MediaToolsMissingError,
  renditionSize,
  THUMBNAIL_FAILED_MESSAGE,
  TRANSCODE_FAILED_MESSAGE,
} from './media-transcoder.js';

// These tests run the real ffmpeg and check its output with ffprobe (FFmpeg
// must be installed; see docs/running-locally.md). The thumbnail reads its
// source over HTTP, as a signed S3 URL is in production; transcodes read a
// local file, as the downloaded copy is (harden-for-growth D3).
const FFMPEG_PATH = process.env.FFMPEG_PATH ?? 'ffmpeg';
const FFPROBE_PATH = process.env.FFPROBE_PATH ?? 'ffprobe';
const execFileAsync = promisify(execFile);

/** A fixture's local path, as a downloaded source would be. */
const fixture = (name: string) => fileURLToPath(new URL(name, FIXTURES));

const CLIP: MediaMetadata = {
  container: {
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    durationSeconds: 1,
    bitRate: 84_832,
  },
  video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
  audio: { codec: 'aac', channels: 1, sampleRate: 44_100 },
};
const TONE: MediaMetadata = {
  container: {
    formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    durationSeconds: 1,
    bitRate: 70_000,
  },
  video: null,
  audio: { codec: 'aac', channels: 1, sampleRate: 44_100 },
};

function createTranscoder(ffmpegPath = FFMPEG_PATH): FfmpegMediaTranscoder {
  const config = {
    get: () => ffmpegPath,
  } as unknown as ConfigService<EnvConfig, true>;
  return new FfmpegMediaTranscoder(config);
}

interface ProbedStream {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
}

async function probeStreams(file: string): Promise<ProbedStream[]> {
  const { stdout } = await execFileAsync(FFPROBE_PATH, [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_streams',
    '-show_format',
    file,
  ]);
  return (JSON.parse(stdout) as { streams: ProbedStream[] }).streams;
}

async function probeFormat(file: string): Promise<string> {
  const { stdout } = await execFileAsync(FFPROBE_PATH, [
    '-v',
    'error',
    '-show_entries',
    'format=format_name',
    '-of',
    'csv=p=0',
    file,
  ]);
  return stdout.trim();
}

describe('FfmpegMediaTranscoder (real ffmpeg)', () => {
  let server: Server;
  let baseUrl: string;
  let dir: string;
  const transcoder = createTranscoder();
  const rendition360 = HLS_RENDITIONS.find((r) => r.name === '360p')!;

  beforeAll(async () => {
    server = await serveFixtures();
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'transcoder-spec-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('makes a 320x240 JPEG thumbnail of clip.mp4', async () => {
    const out = join(dir, 'thumbnail.jpg');

    await transcoder.thumbnail(
      `${baseUrl}/clip.mp4?X-Amz-Signature=s`,
      out,
      CLIP,
    );

    expect(await probeStreams(out)).toMatchObject([
      { codec_type: 'video', codec_name: 'mjpeg', width: 320, height: 240 },
    ]);
  });

  it('makes an H.264/AAC 320x240 MP4 preview of clip.mp4, reporting progress to 100', async () => {
    const out = join(dir, 'preview.mp4');
    const progress: (number | null)[] = [];

    await transcoder.preview(fixture('clip.mp4'), out, CLIP, {
      onProgress: (p) => progress.push(p),
    });

    expect(await probeFormat(out)).toContain('mp4');
    const streams = await probeStreams(out);
    expect(streams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          codec_type: 'video',
          codec_name: 'h264',
          width: 320,
          height: 240,
        }),
        expect.objectContaining({ codec_type: 'audio', codec_name: 'aac' }),
      ]),
    );
    expect(progress.at(-1)).toBe(100);
  });

  it('makes an AAC-only MP4 preview of tone.m4a', async () => {
    const out = join(dir, 'preview.mp4');

    await transcoder.preview(fixture('tone.m4a'), out, TONE);

    expect(await probeFormat(out)).toContain('mp4');
    expect(await probeStreams(out)).toMatchObject([
      { codec_type: 'audio', codec_name: 'aac' },
    ]);
  });

  it('makes a 360p HLS rendition of clip.mp4 that stays 240 high', async () => {
    const progress: (number | null)[] = [];

    await transcoder.hlsRendition(
      fixture('clip.mp4'),
      dir,
      rendition360,
      CLIP,
      {
        onProgress: (p) => progress.push(p),
      },
    );

    const files = (await readdir(dir)).sort();
    expect(files).toEqual(['index.m3u8', 'segment_00000.ts']);
    const playlist = await readFile(join(dir, 'index.m3u8'), 'utf8');
    expect(playlist).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
    expect(playlist).toContain('segment_00000.ts');
    expect(playlist).toContain('#EXT-X-ENDLIST');
    const streams = await probeStreams(join(dir, 'segment_00000.ts'));
    expect(streams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          codec_type: 'video',
          codec_name: 'h264',
          ...renditionSize(CLIP, 360),
        }),
        expect.objectContaining({ codec_type: 'audio', codec_name: 'aac' }),
      ]),
    );
    expect(renditionSize(CLIP, 360)).toEqual({ width: 320, height: 240 });
    expect(progress.at(-1)).toBe(100);
  });

  it('fails with a short retryable message, without the path', async () => {
    const err = await transcoder
      .preview(fixture('not-media.mp4'), join(dir, 'p.mp4'), CLIP)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(MediaToolsMissingError);
    expect((err as Error).message).toBe(TRANSCODE_FAILED_MESSAGE);
  });

  it('names the thumbnail in its failure message', async () => {
    await expect(
      transcoder.thumbnail(`${baseUrl}/missing.mp4`, join(dir, 't.jpg'), CLIP),
    ).rejects.toThrow(THUMBNAIL_FAILED_MESSAGE);
  });

  it('reads only local files when transcoding, never URLs', async () => {
    await expect(
      transcoder.preview(`${baseUrl}/clip.mp4`, join(dir, 'p.mp4'), CLIP),
    ).rejects.toThrow(TRANSCODE_FAILED_MESSAGE);
  });

  it('reads only URLs for the thumbnail, never local files', async () => {
    await expect(
      transcoder.thumbnail(fixture('clip.mp4'), join(dir, 't.jpg'), CLIP),
    ).rejects.toThrow(THUMBNAIL_FAILED_MESSAGE);
  });

  it('reads the source only with the demuxer ffprobe found', async () => {
    // An HLS playlist that ffmpeg would follow to another local file if it
    // picked the demuxer itself.
    await copyFile(fixture('clip.mp4'), join(dir, 'other.mp4'));
    const playlist = join(dir, 'source.m3u8');
    await writeFile(
      playlist,
      '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nother.mp4\n#EXT-X-ENDLIST\n',
    );

    await expect(
      transcoder.preview(playlist, join(dir, 'p.mp4'), CLIP),
    ).rejects.toThrow(TRANSCODE_FAILED_MESSAGE);
  });

  it('refuses a source whose format is not accepted, without reading it', async () => {
    // As a worker without the format list would have probed it.
    const probedAsHls: MediaMetadata = {
      ...CLIP,
      container: { ...CLIP.container, formatName: 'hls' },
    };
    const playlist = join(dir, 'source');
    await writeFile(playlist, hlsPlaylist(fixture('clip.mp4')));
    const out = join(dir, 'out');
    await mkdir(out);

    for (const run of [
      () => transcoder.preview(playlist, join(out, 'p.mp4'), probedAsHls),
      () => transcoder.hlsRendition(playlist, out, rendition360, probedAsHls),
      () =>
        transcoder.thumbnail(
          `${baseUrl}/clip.mp4`,
          join(out, 't.jpg'),
          probedAsHls,
        ),
    ]) {
      await expect(run()).rejects.toBeInstanceOf(UnsupportedMediaError);
    }
    expect(await readdir(out)).toEqual([]);
  });

  it('reports progress on a source with no known duration', async () => {
    // Written as a live stream, as browsers record: the file has no duration.
    // Four minutes, made by repeating a short clip, so that the transcode
    // runs well past FFmpeg's first progress blocks (every 0.5 s).
    const clip = join(dir, 'clip.webm');
    const source = join(dir, 'recording.webm');
    const make =
      '-v error -f lavfi -i testsrc=duration=10:size=640x480:rate=25';
    const encode = '-c:v libvpx -deadline realtime -cpu-used 8';
    await execFileAsync(FFMPEG_PATH, [...`${make} ${encode}`.split(' '), clip]);
    const repeat = ['-v', 'error', '-stream_loop', '23', '-i', clip];
    const asLive = ['-c', 'copy', '-f', 'webm', '-live', '1', source];
    await execFileAsync(FFMPEG_PATH, [...repeat, ...asLive]);
    const progress: (number | null)[] = [];

    await transcoder.preview(
      source,
      join(dir, 'p.mp4'),
      {
        container: {
          formatName: 'matroska,webm',
          durationSeconds: null,
          bitRate: null,
        },
        video: { codec: 'vp8', width: 640, height: 480, frameRate: 25 },
        audio: null,
      },
      { onProgress: (p) => progress.push(p) },
    );

    expect(progress.slice(0, -1)).toContain(null);
    expect(progress.at(-1)).toBe(100);
  }, 60_000);

  it('reports a missing binary as MediaToolsMissing', async () => {
    const missing = createTranscoder('ffmpeg-that-does-not-exist');

    await expect(
      missing.preview(fixture('clip.mp4'), join(dir, 'p.mp4'), CLIP),
    ).rejects.toBeInstanceOf(MediaToolsMissingError);
    await expect(missing.onApplicationBootstrap()).rejects.toThrow(
      /ffmpeg not found/,
    );
  });

  it('passes its startup check when ffmpeg runs', async () => {
    await expect(transcoder.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});

describe('renditionSize', () => {
  const video = (width: number, height: number): MediaMetadata => ({
    ...CLIP,
    video: { codec: 'h264', width, height, frameRate: 25 },
  });

  it.each([
    [1920, 1080, 720, { width: 1280, height: 720 }],
    [1920, 1080, 360, { width: 640, height: 360 }],
    [1280, 720, 1080, { width: 1280, height: 720 }],
    [320, 240, 360, { width: 320, height: 240 }],
    [1080, 1920, 720, { width: 406, height: 720 }],
    [641, 481, 1080, { width: 640, height: 480 }],
  ])('%ix%i at %ip is %o', (w, h, target, size) => {
    expect(renditionSize(video(w, h), target)).toEqual(size);
  });

  it('is null for audio', () => {
    expect(renditionSize(TONE, 360)).toBeNull();
  });
});
