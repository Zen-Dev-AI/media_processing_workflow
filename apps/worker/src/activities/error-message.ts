import { JOB_ERROR_MESSAGE_MAX_LENGTH } from '@repo/contracts';

const FALLBACK_MESSAGE = 'Processing failed';

/**
 * Turns any failure message into the single human-readable line stored on a
 * failed job: first non-empty line only (no stack traces), whitespace
 * collapsed, truncated to the contract's maximum length.
 */
export function toSafeErrorMessage(message: string | undefined): string {
  const firstLine = (message ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .find((line) => line.length > 0);

  if (!firstLine) {
    return FALLBACK_MESSAGE;
  }
  if (firstLine.length <= JOB_ERROR_MESSAGE_MAX_LENGTH) {
    return firstLine;
  }
  return `${firstLine.slice(0, JOB_ERROR_MESSAGE_MAX_LENGTH - 1)}…`;
}
