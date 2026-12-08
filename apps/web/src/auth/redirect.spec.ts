import { describe, expect, it } from 'vitest';
import { DEFAULT_SIGNED_IN_PATH, safeRedirect } from './redirect';

describe('safeRedirect', () => {
  it.each(['/jobs', '/jobs?page=2', '/'])(
    'keeps the in-app path %j',
    (path) => {
      expect(safeRedirect(path)).toBe(path);
    },
  );

  it.each([
    undefined,
    '',
    'jobs',
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    'javascript:alert(1)',
    42,
  ])('falls back to the jobs page for %j', (redirect) => {
    expect(safeRedirect(redirect)).toBe(DEFAULT_SIGNED_IN_PATH);
  });
});
