import { ApiErrorResponseSchema } from '@repo/contracts/errors';
import ky from 'ky';
import { apiUrl } from '~/lib/config';

/**
 * The API's base ky instance, without authentication. Non-2xx responses
 * throw ky's `HTTPError`; when the body matches the API's error contract, its
 * `message` replaces ky's generic one, so callers can show `error.message`.
 *
 * Use `api` from `./client` for API calls; this one is for the token
 * endpoints (`./auth`), which must not go through the refresh-on-401 hook.
 */
export const baseApi = ky.create({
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
