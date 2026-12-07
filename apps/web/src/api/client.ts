import { ApiErrorResponseSchema } from '@repo/contracts/errors';
import ky from 'ky';
import { apiUrl } from '~/lib/config';

/**
 * Shared ky instance for every API module in this folder.
 *
 * Non-2xx responses throw ky's `HTTPError`. When the body matches the API's
 * error contract, its `message` replaces ky's generic one, so callers can
 * show `error.message` directly.
 */
export const api = ky.create({
  prefixUrl: apiUrl,
  retry: 0,
  hooks: {
    beforeError: [
      async (error) => {
        const body: unknown = await error.response
          .clone()
          .json()
          .catch(() => undefined);
        const parsed = ApiErrorResponseSchema.safeParse(body);
        if (parsed.success) {
          error.message = parsed.data.message;
        }
        return error;
      },
    ],
  },
});
