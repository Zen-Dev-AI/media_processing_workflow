import type { MediaMetadata } from '@repo/contracts/uploads';
import { planOutputs } from './plan.js';

function video(width: number, height: number): MediaMetadata {
  return {
    container: { formatName: 'mov,mp4', durationSeconds: 10, bitRate: 1 },
    video: { codec: 'h264', width, height, frameRate: 25 },
    audio: { codec: 'aac', channels: 2, sampleRate: 48_000 },
  };
}

describe('planOutputs', () => {
  it('320x240: only the 360p rendition, which is never skipped', () => {
    expect(planOutputs(video(320, 240))).toEqual({
      run: ['thumbnail', 'preview', 'hls_360p', 'hls_playlist'],
      skipped: ['hls_720p', 'hls_1080p'],
    });
  });

  it('1280x720: 360p and 720p', () => {
    expect(planOutputs(video(1280, 720))).toEqual({
      run: ['thumbnail', 'preview', 'hls_360p', 'hls_720p', 'hls_playlist'],
      skipped: ['hls_1080p'],
    });
  });

  it('1920x1080: every rendition', () => {
    expect(planOutputs(video(1920, 1080))).toEqual({
      run: [
        'thumbnail',
        'preview',
        'hls_360p',
        'hls_720p',
        'hls_1080p',
        'hls_playlist',
      ],
      skipped: [],
    });
  });

  it('audio only: just the preview', () => {
    expect(planOutputs({ ...video(1, 1), video: null })).toEqual({
      run: ['preview'],
      skipped: [
        'thumbnail',
        'hls_360p',
        'hls_720p',
        'hls_1080p',
        'hls_playlist',
      ],
    });
  });
});
