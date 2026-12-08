import type { CurrentUser, TokenResponse } from '@repo/contracts/auth';
import { refreshTokens } from '~/api/auth';

// The signed-in session, in memory only (add-authentication D9): the access
// token never touches storage, so a reload starts empty and the first
// signed-in page calls refresh(), which uses the HttpOnly refresh cookie.

interface SessionState {
  accessToken: string | null;
  user: CurrentUser | null;
}

let state: SessionState = { accessToken: null, user: null };
let pendingRefresh: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

function setState(next: SessionState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

export const session = {
  get accessToken(): string | null {
    return state.accessToken;
  },

  get user(): CurrentUser | null {
    return state.user;
  },

  /** Stores what sign-up, sign-in or refresh returned. */
  start(tokens: TokenResponse): void {
    setState({ accessToken: tokens.accessToken, user: tokens.user });
  },

  clear(): void {
    setState({ accessToken: null, user: null });
  },

  /**
   * Gets a new access token with the refresh cookie; `true` on success.
   * Single-flight: concurrent callers (several requests that got 401 at
   * once) share one request, since a refresh token works once and a second
   * request with the same cookie would count as a reuse and end the sign-in.
   * On failure the session is cleared.
   */
  refresh(): Promise<boolean> {
    pendingRefresh ??= refreshTokens()
      .then((tokens) => {
        session.start(tokens);
        return true;
      })
      .catch(() => {
        session.clear();
        return false;
      })
      .finally(() => {
        pendingRefresh = null;
      });
    return pendingRefresh;
  },

  /** For `useSyncExternalStore`. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /** For `useSyncExternalStore`: the user, which changes when the session does. */
  getUser(): CurrentUser | null {
    return state.user;
  },
};
