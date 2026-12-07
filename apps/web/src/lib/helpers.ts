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
