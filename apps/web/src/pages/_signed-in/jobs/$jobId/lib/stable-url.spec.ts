import { describe, expect, it } from 'vitest';
import { sameObject } from './stable-url';

const KEY = 'https://media.s3.amazonaws.com/jobs/j/outputs/preview.mp4';

describe('sameObject', () => {
  it('ignores the signature', () => {
    expect(sameObject(`${KEY}?X-Amz-Date=1`, `${KEY}?X-Amz-Date=2`)).toBe(true);
  });

  it('tells different objects apart', () => {
    expect(
      sameObject(`${KEY}?a=1`, KEY.replace('preview.mp4', 'thumbnail.jpg')),
    ).toBe(false);
  });
});
