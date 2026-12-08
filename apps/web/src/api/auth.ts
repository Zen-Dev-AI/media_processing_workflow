import {
  type CurrentUser,
  CurrentUserSchema,
  type SignInRequest,
  type SignUpRequest,
  type TokenResponse,
  TokenResponseSchema,
} from '@repo/contracts/auth';
import { baseApi } from './http';

// The token endpoints (add-authentication D4). Only these send
// `credentials: 'include'`, so only they ask the browser for the refresh
// cookie (which is also scoped to /auth/token). Responses are parsed
// against @repo/contracts.

/** `credentials: 'include'`: send and accept the refresh cookie. */
const withCookie = { credentials: 'include' } as const;

export async function signUp(body: SignUpRequest): Promise<TokenResponse> {
  const data = await baseApi
    .post('auth/sign-up', { json: body, ...withCookie })
    .json();
  return TokenResponseSchema.parse(data);
}

export async function signIn(body: SignInRequest): Promise<TokenResponse> {
  const data = await baseApi
    .post('auth/token', { json: body, ...withCookie })
    .json();
  return TokenResponseSchema.parse(data);
}

/** A new access token from the refresh cookie; throws `HTTPError` 401 when the sign-in has ended. */
export async function refreshTokens(): Promise<TokenResponse> {
  const data = await baseApi.post('auth/token/refresh', withCookie).json();
  return TokenResponseSchema.parse(data);
}

/** Ends the sign-in and clears the cookie. */
export async function signOut(): Promise<void> {
  await baseApi.post('auth/token/revoke', withCookie);
}

/** The user an access token belongs to. */
export async function fetchMe(accessToken: string): Promise<CurrentUser> {
  const data = await baseApi
    .get('auth/me', { headers: { authorization: `Bearer ${accessToken}` } })
    .json();
  return CurrentUserSchema.parse(data);
}
