import { refreshCookiePath } from './refresh-cookie.js';

describe('refreshCookiePath (add-staging-stage D8)', () => {
  it('scopes the cookie to /auth/token without a route prefix', () => {
    expect(refreshCookiePath('')).toBe('/auth/token');
  });

  it('follows the route prefix', () => {
    expect(refreshCookiePath('api')).toBe('/api/auth/token');
    expect(refreshCookiePath('api/v1')).toBe('/api/v1/auth/token');
  });
});
