import { resolveApiUrl } from './helpers';

/**
 * The SPA shell is prerendered in Node at build time, where there is no
 * `window`; nothing calls the API then, so any origin will do.
 */
const pageOrigin =
  typeof window === 'undefined' ? 'http://localhost' : window.location.origin;

/**
 * Absolute base URL of the NestJS API. The app is an SPA, so this only runs
 * in the browser; `VITE_API_URL` is inlined at build time. It may be
 * relative (`/api`) when the web app and the API share one address
 * (add-staging-stage D9).
 */
export const apiUrl: string = resolveApiUrl(
  import.meta.env.VITE_API_URL,
  pageOrigin,
);
