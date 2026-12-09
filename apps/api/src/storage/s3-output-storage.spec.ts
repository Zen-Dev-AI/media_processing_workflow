import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import { S3OutputStorage } from './s3-output-storage.js';

// Signing is local (no network), so the real SDK signs and the link is
// checked; reads stub `send`.
describe('S3OutputStorage', () => {
  const key = 'jobs/0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b/outputs/thumbnail.jpg';
  const config = {
    get: vi.fn(() => 'media'),
  } as unknown as ConfigService<EnvConfig, true>;

  function createStorage() {
    const s3 = new S3Client({
      region: 'us-east-1',
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    });
    return { storage: new S3OutputStorage(s3, config), s3 };
  }

  it('signs a GET link for an output key, valid for the given time', async () => {
    const url = new URL(await createStorage().storage.signReadUrl(key, 3600));

    expect(url.hostname).toBe('media.s3.us-east-1.amazonaws.com');
    expect(url.pathname).toBe(`/${key}`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('3600');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads an output as text', async () => {
    const { storage, s3 } = createStorage();
    const send = vi.spyOn(s3, 'send').mockResolvedValueOnce({
      Body: { transformToString: async () => '#EXTM3U\n' },
    } as never);

    expect(await storage.readText(key)).toBe('#EXTM3U\n');
    const [command] = send.mock.calls[0] as unknown as [GetObjectCommand];
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect(command.input).toEqual({ Bucket: 'media', Key: key });
  });

  it.each([
    'jobs/0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b/source',
    'uploads/0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b',
  ])('refuses %s, which is not a job output', async (other) => {
    const { storage } = createStorage();

    await expect(storage.signReadUrl(other, 60)).rejects.toThrow(
      'Not a job output key',
    );
    await expect(storage.readText(other)).rejects.toThrow(
      'Not a job output key',
    );
  });
});
