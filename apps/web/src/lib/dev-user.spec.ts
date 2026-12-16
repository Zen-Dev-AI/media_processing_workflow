import { afterEach, describe, expect, it, vi } from 'vitest';
import { devSignInDefaults } from './dev-user';

describe('devSignInDefaults', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns the development user in a development build', () => {
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_DEV_USER_EMAIL', 'admin@test.com');
    vi.stubEnv('VITE_DEV_USER_PASSWORD', 'a-long-enough-password');

    expect(devSignInDefaults()).toEqual({
      email: 'admin@test.com',
      password: 'a-long-enough-password',
    });
  });

  it('returns empty values when the settings are unset', () => {
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_DEV_USER_EMAIL', undefined);
    vi.stubEnv('VITE_DEV_USER_PASSWORD', undefined);

    expect(devSignInDefaults()).toEqual({ email: '', password: '' });
  });

  it('returns empty values outside a development build', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DEV_USER_EMAIL', 'admin@test.com');
    vi.stubEnv('VITE_DEV_USER_PASSWORD', 'a-long-enough-password');

    expect(devSignInDefaults()).toEqual({ email: '', password: '' });
  });
});
