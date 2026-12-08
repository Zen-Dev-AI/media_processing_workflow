/** Where to go after signing in when no (usable) redirect was given. */
export const DEFAULT_SIGNED_IN_PATH = '/jobs';

/**
 * The `redirect` search parameter, if it is a path inside this app.
 * Anything else (`https://evil.example`, `//evil.example`, `/\evil.example`)
 * falls back to the jobs page, so the sign-in page is not an open redirect
 * (add-authentication D9).
 */
export function safeRedirect(redirect: unknown): string {
  if (
    typeof redirect === 'string' &&
    redirect.startsWith('/') &&
    !redirect.startsWith('//') &&
    !redirect.startsWith('/\\')
  ) {
    return redirect;
  }
  return DEFAULT_SIGNED_IN_PATH;
}
