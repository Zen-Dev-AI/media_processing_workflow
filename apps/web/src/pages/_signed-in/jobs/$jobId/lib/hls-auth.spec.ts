import { describe, expect, it } from 'vitest';
import { hlsAuthorization } from './hls-auth';

const API = 'http://localhost:3001';
const JOB = '0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b';

describe('hlsAuthorization', () => {
  it('adds the bearer token to playlists on the API', () => {
    expect(
      hlsAuthorization(`${API}/jobs/${JOB}/hls/360p/index.m3u8`, API, 'tok'),
    ).toBe('Bearer tok');
  });

  it('accepts an API URL configured with a trailing slash', () => {
    expect(
      hlsAuthorization(`${API}/jobs/${JOB}/hls/master.m3u8`, `${API}/`, 'tok'),
    ).toBe('Bearer tok');
  });

  it.each([
    [
      'a signed S3 segment',
      `https://media.s3.us-east-1.amazonaws.com/jobs/${JOB}/outputs/hls/360p/segment_00000.ts?X-Amz-Signature=abc`,
    ],
    ['a host that only starts like the API', 'http://localhost:30011/jobs/x'],
    ['a look-alike host', 'http://localhost:3001.example.com/jobs/x'],
  ])('sends no header to %s', (_label, url) => {
    expect(hlsAuthorization(url, API, 'tok')).toBeNull();
  });

  it('sends no header without a token', () => {
    expect(hlsAuthorization(`${API}/jobs/x`, API, null)).toBeNull();
  });
});
