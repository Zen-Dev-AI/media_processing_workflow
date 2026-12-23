import { describe, expect, it } from 'vitest';
import { captionsLabel, captionsTrack } from './captions';

describe('captionsLabel', () => {
  it.each([
    ['en-US', 'American English'],
    ['fr-FR', 'French (France)'],
    ['und', 'Captions'],
    ['not a tag', 'Captions'],
  ])('labels %s as %s', (language, label) => {
    expect(captionsLabel(language)).toBe(label);
  });
});

describe('captionsTrack', () => {
  const captions = {
    url: 'https://media.example/captions.vtt?sig=2',
    language: 'en-US',
  };

  it('uses the stable link, not the newest one', () => {
    const kept = 'https://media.example/captions.vtt?sig=1';

    expect(captionsTrack(captions, kept)).toEqual({
      url: kept,
      language: 'en-US',
      label: 'American English',
    });
  });

  it('offers nothing for a job without captions', () => {
    expect(captionsTrack(null, null)).toBeNull();
  });
});
