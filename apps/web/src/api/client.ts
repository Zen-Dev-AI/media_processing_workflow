import { session } from '~/auth/session';
import { baseApi } from './http';

let onSignedOut: () => void = () => {};

/**
 * What to do when a request's sign-in has ended (refresh failed): the router
 * sends the user to the sign-in page. Set once in `router.tsx`.
 */
export function setSignedOutHandler(handler: () => void): void {
  onSignedOut = handler;
}

/** Runs the signed-out handler, for callers outside ky (the event stream). */
export function signOutNow(): void {
  onSignedOut();
}

/**
 * Shared ky instance for every API module in this folder (except `./auth`).
 *
 * - Sends the in-memory access token as `Authorization: Bearer ...`.
 * - On 401 (usually an access token that expired after 15 minutes), refreshes
 *   once with the refresh cookie and retries the request with the new token.
 *   Concurrent 401s share one refresh (`session.refresh()` is single-flight).
 * - If the refresh fails, the session is cleared and `onSignedOut` runs.
 * - Never sends cookies: only the token endpoints do.
 *
 * Error bodies become `error.message` as described in `./http`.
 */
export const api = baseApi.extend({
  hooks: {
    beforeRequest: [
      (request) => {
        const token = session.accessToken;
        if (token) {
          request.headers.set('authorization', `Bearer ${token}`);
        }
      },
    ],
    afterResponse: [
      async (request, _options, response) => {
        if (response.status !== 401) {
          return;
        }
        const sentToken = request.headers.get('authorization');
        // Another request may already have refreshed since this one left.
        const current = session.accessToken;
        const refreshed =
          current && `Bearer ${current}` !== sentToken
            ? true
            : await session.refresh();
        if (!refreshed || !session.accessToken) {
          onSignedOut();
          return;
        }
        const retry = new Request(request, {
          headers: new Headers(request.headers),
        });
        retry.headers.set('authorization', `Bearer ${session.accessToken}`);
        // Plain fetch: one retry, no second refresh. A 401 here is returned
        // as is and becomes an HTTPError for the caller.
        return fetch(retry);
      },
    ],
  },
});
