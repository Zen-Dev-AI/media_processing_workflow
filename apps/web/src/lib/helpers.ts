/**
 * Turns anything thrown or reported as an error (an Error, a string, or a
 * Standard Schema issue from TanStack Form) into a message for display.
 */
export function getErrorMessage(
  error: unknown,
  fallback = 'Something went wrong',
): string {
  if (typeof error === 'string') {
    return error;
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }
  return fallback;
}

/**
 * The API's absolute base URL (add-staging-stage D9). A relative
 * `VITE_API_URL` such as `/api` resolves against the page's origin, so one
 * build works at any address that serves the API under `/api`. The rest of
 * the app (ky's prefix, the HLS token check) always gets an absolute URL,
 * without a trailing slash.
 */
export function resolveApiUrl(
  configured: string | undefined,
  origin: string,
  fallback = 'http://localhost:3001',
): string {
  const value =
    configured === undefined || configured === '' ? fallback : configured;
  return new URL(value, origin).href.replace(/\/+$/, '');
}
