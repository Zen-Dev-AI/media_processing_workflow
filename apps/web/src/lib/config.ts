/**
 * Base URL of the NestJS API. The app is an SPA, so this only runs in the
 * browser; `VITE_API_URL` is inlined at build time.
 */
export const apiUrl: string =
  import.meta.env.VITE_API_URL ?? 'http://localhost:3001';
