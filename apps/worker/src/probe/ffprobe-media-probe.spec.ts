import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { concatList, dashManifest, hlsPlaylist } from '../testing/playlists.js';
import { FIXTURES, serveFixtures } from '../testing/serve-fixtures.js';
import { FfprobeMediaProbe } from './ffprobe-media-probe.js';
import {
  UNACCEPTED_FORMAT_MESSAGE,
  UNSUPPORTED_MEDIA_MESSAGE,
  UnsupportedMediaError,
} from './media-probe.js';

// These tests run the real ffprobe (FFmpeg must be installed; see
// docs/running-locally.md). Fixtures are served over HTTP, as signed S3 URLs
// are in production, so the protocol whitelist is exercised too.
const FFPROBE_PATH = process.env.FFPROBE_PATH ?? 'ffprobe';

function createProbe(ffprobePath = FFPROBE_PATH): FfprobeMediaProbe {
  const config = {
    get: () => ffprobePath,
  } as unknown as ConfigService<EnvConfig, true>;
  return new FfprobeMediaProbe(config);
}

describe('FfprobeMediaProbe (real ffprobe)', () => {
  let server: Server;
  let baseUrl: string;
  const probe = createProbe();

  beforeAll(async () => {
    server = await serveFixtures();
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
  });

  it('reads clip.mp4: h264 video and aac audio, 1 s', async () => {
    const metadata = await probe.probe(
      `${baseUrl}/clip.mp4?X-Amz-Signature=abc`,
    );

    expect(metadata).toMatchObject({
      container: { formatName: 'mov,mp4,m4a,3gp,3g2,mj2', durationSeconds: 1 },
      video: { codec: 'h264', width: 320, height: 240, frameRate: 25 },
      audio: { codec: 'aac', channels: 1, sampleRate: 44100 },
    });
    expect(metadata.container.bitRate).toBeGreaterThan(0);
  });

  it('reads tone.m4a: audio only', async () => {
    const metadata = await probe.probe(`${baseUrl}/tone.m4a`);

    expect(metadata.video).toBeNull();
    expect(metadata.audio?.codec).toBe('aac');
  });

  it('rejects not-media.mp4 as unsupported (not retryable)', async () => {
    const err = await probe
      .probe(`${baseUrl}/not-media.mp4`)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UnsupportedMediaError);
    expect(err).toMatchObject({
      name: 'UnsupportedMedia',
      message: UNSUPPORTED_MEDIA_MESSAGE,
    });
  });

  it('reports an HTTP error as retryable, without the signed URL', async () => {
    const url = `${baseUrl}/missing.mp4?X-Amz-Signature=secret`;

    const err = (await probe.probe(url).catch((e: unknown) => e)) as Error;

    expect(err).not.toBeInstanceOf(UnsupportedMediaError);
    expect(err.message).toMatch(/^ffprobe failed: .*404/);
    expect(err.message).not.toContain('secret');
  });

  it('refuses protocols outside the whitelist, such as local files', async () => {
    const err = (await probe
      .probe(
        new URL('clip.mp4', FIXTURES).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
      )
      .catch((e: unknown) => e)) as Error;

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(UnsupportedMediaError);
    expect(err.message).toContain('ffprobe failed');
  });
});

describe('FfprobeMediaProbe accepted formats (real ffprobe)', () => {
  const FFMPEG_PATH = process.env.FFMPEG_PATH ?? 'ffmpeg';
  const files = new Map<string, Buffer>();
  const requested: string[] = [];
  const probe = createProbe();
  let server: Server;
  let baseUrl: string;

  const VIDEO = ['-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=5'];
  const AUDIO = ['-f', 'lavfi', '-i', 'sine=duration=1'];
  const H264 = ['-c:v', 'libx264', '-c:a', 'aac'];
  const MEDIA: [name: string, args: string[]][] = [
    ['clip.mov', [...VIDEO, ...AUDIO, ...H264]],
    ['clip.mkv', [...VIDEO, ...AUDIO, ...H264]],
    ['clip.webm', [...VIDEO, ...AUDIO, '-c:v', 'libvpx', '-c:a', 'libopus']],
    ['tone.mp3', AUDIO],
    ['tone.wav', AUDIO],
    ['tone.flac', AUDIO],
    ['tone.ogg', [...AUDIO, '-c:a', 'libvorbis']],
  ];

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'probe-spec-'));
    try {
      await Promise.all(
        MEDIA.map(async ([name, args]) => {
          const file = join(dir, name);
          await promisify(execFile)(FFMPEG_PATH, [
            '-v',
            'error',
            ...args,
            file,
          ]);
          files.set(name, await readFile(file));
        }),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    server = await serveFixtures({
      files,
      contentTypes: new Map([
        ['hls', 'audio/mpegurl'],
        ['dash', 'application/dash+xml'],
      ]),
      onRequest: (name) => requested.push(name),
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    files.set('hls', Buffer.from(hlsPlaylist(`${baseUrl}/clip.mp4`)));
    files.set('dash', Buffer.from(dashManifest(`${baseUrl}/clip.mp4`)));
    files.set('concat', Buffer.from(concatList('clip.mp4')));
  }, 60_000);

  afterAll(() => {
    server?.close();
  });

  beforeEach(() => {
    requested.length = 0;
  });

  it.each(['hls', 'dash', 'concat'])(
    'refuses a %s file for good, and never requests what it names',
    async (name) => {
      const err = await probe
        .probe(`${baseUrl}/${name}?X-Amz-Signature=s`)
        .catch((e: unknown) => e);

      expect([...new Set(requested)]).toEqual([name]);
      expect(err).toBeInstanceOf(UnsupportedMediaError);
      expect(err).toMatchObject({ message: UNACCEPTED_FORMAT_MESSAGE });
    },
  );

  it.each(['clip.mp4', 'tone.m4a', ...MEDIA.map(([name]) => name)])(
    'still reads %s',
    async (name) => {
      const metadata = await probe.probe(`${baseUrl}/${name}`);

      expect(metadata.audio).not.toBeNull();
      expect(metadata.video === null).toBe(name.startsWith('tone'));
    },
  );
});

describe('FfprobeMediaProbe startup check', () => {
  it('passes when ffprobe runs', async () => {
    await expect(
      createProbe().onApplicationBootstrap(),
    ).resolves.toBeUndefined();
  });

  it('fails with the documented message when FFPROBE_PATH points to a missing binary', async () => {
    await expect(
      createProbe('/no/such/ffprobe').onApplicationBootstrap(),
    ).rejects.toThrow(
      'ffprobe not found at "/no/such/ffprobe": install FFmpeg or set FFPROBE_PATH',
    );
  });
});

describe('FfprobeMediaProbe error handling', () => {
  function probeWithRun(
    run: () => Promise<{ stdout: string; stderr: string }>,
  ) {
    const probe = createProbe();
    vi.spyOn(probe as unknown as { run: typeof run }, 'run').mockImplementation(
      run,
    );
    return probe;
  }

  const execError = (fields: Record<string, unknown>) =>
    Object.assign(new Error('Command failed'), fields);

  it('reports a timeout as retryable', async () => {
    const probe = probeWithRun(() =>
      Promise.reject(
        execError({ killed: true, signal: 'SIGTERM', stderr: '' }),
      ),
    );

    await expect(probe.probe('http://x/y')).rejects.toThrow(
      'ffprobe timed out after 60 s',
    );
  });

  it('reports a binary that disappeared after startup as retryable', async () => {
    const probe = probeWithRun(() =>
      Promise.reject(execError({ code: 'ENOENT' })),
    );

    await expect(probe.probe('http://x/y')).rejects.toThrow(
      /^ffprobe not found at/,
    );
  });

  it('treats successful output without audio or video as unsupported', async () => {
    const probe = probeWithRun(async () => ({
      stdout: JSON.stringify({
        format: { format_name: 'srt' },
        streams: [{ codec_type: 'subtitle' }],
      }),
      stderr: '',
    }));

    await expect(probe.probe('http://x/y')).rejects.toBeInstanceOf(
      UnsupportedMediaError,
    );
  });

  it('reports unreadable output as retryable', async () => {
    const probe = probeWithRun(async () => ({
      stdout: 'not json',
      stderr: '',
    }));

    const err = await probe.probe('http://x/y').catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(UnsupportedMediaError);
    expect(err).toMatchObject({
      message: 'ffprobe returned output that could not be read',
    });
  });
});
