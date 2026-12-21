import { describe, expect, it } from 'vitest';
import { hlsAuthorization } from '../pages/_signed-in/jobs/$jobId/lib/hls-auth';
import { resolveApiUrl } from './helpers';

const ORIGIN = 'https://d111111abcdef8.cloudfront.net';

describe('resolveApiUrl (add-staging-stage D9)', () => {
  it('keeps an absolute URL', () => {
    expect(resolveApiUrl('http://localhost:3001', ORIGIN)).toBe(
      'http://localhost:3001',
    );
  });

  it('resolves a relative URL against the page origin', () => {
    expect(resolveApiUrl('/api', ORIGIN)).toBe(`${ORIGIN}/api`);
  });

  it('drops a trailing slash', () => {
    expect(resolveApiUrl('/api/', ORIGIN)).toBe(`${ORIGIN}/api`);
    expect(resolveApiUrl('http://localhost:3001/', ORIGIN)).toBe(
      'http://localhost:3001',
    );
  });

  it('falls back to the local API when unset or blank', () => {
    expect(resolveApiUrl(undefined, ORIGIN)).toBe('http://localhost:3001');
    expect(resolveApiUrl('', ORIGIN)).toBe('http://localhost:3001');
  });

  it('gives the HLS token check a base it can match', () => {
    const api = resolveApiUrl('/api', ORIGIN);
    const playlist = `${ORIGIN}/api/jobs/x/hls/master.m3u8`;
    expect(hlsAuthorization(playlist, api, 'tok')).toBe('Bearer tok');
    // The web app's own files on the same origin get no token.
    expect(hlsAuthorization(`${ORIGIN}/assets/app.js`, api, 'tok')).toBeNull();
  });
});
