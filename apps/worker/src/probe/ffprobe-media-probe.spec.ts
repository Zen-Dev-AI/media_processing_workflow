import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { FfprobeMediaProbe } from './ffprobe-media-probe.js';
import {
  UNSUPPORTED_MEDIA_MESSAGE,
  UnsupportedMediaError,
} from './media-probe.js';

// These tests run the real ffprobe (FFmpeg must be installed; see
// docs/running-locally.md). Fixtures are served over HTTP, as signed S3 URLs
// are in production, so the protocol whitelist is exercised too.
const FFPROBE_PATH = process.env.FFPROBE_PATH ?? 'ffprobe';
const FIXTURES = new URL('../../../../test-fixtures/media/', import.meta.url);

function createProbe(ffprobePath = FFPROBE_PATH): FfprobeMediaProbe {
  const config = {
    get: () => ffprobePath,
  } as unknown as ConfigService<EnvConfig, true>;
  return new FfprobeMediaProbe(config);
}

/** Serves test-fixtures/media, with byte ranges as S3 does. */
function serveFixtures(): Promise<Server> {
  const server = createServer((req, res) => {
    const name = (req.url ?? '').split('?')[0]?.slice(1) ?? '';
    readFile(new URL(name, FIXTURES)).then(
      (body) => {
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        if (!range) {
          res.writeHead(200, {
            'Content-Length': body.length,
            'Accept-Ranges': 'bytes',
          });
          res.end(body);
          return;
        }
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : body.length - 1;
        res.writeHead(206, {
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${body.length}`,
          'Accept-Ranges': 'bytes',
        });
        res.end(body.subarray(start, end + 1));
      },
      () => {
        res.writeHead(404).end();
      },
    );
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server)),
  );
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
