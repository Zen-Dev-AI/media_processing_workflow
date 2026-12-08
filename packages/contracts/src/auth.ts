import { z } from 'zod';

// Sign-up, sign-in and the tokens they return.
// See openspec/changes/add-authentication/design.md (D2, D4, D7).

/** NIST SP 800-63B lengths; no composition rules. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/** Longest address SMTP allows. */
export const EMAIL_MAX_LENGTH = 254;

/**
 * How emails are compared and stored: trimmed, Unicode NFC, lower-case.
 */
export function normalizeEmail(email: string): string {
  return email.trim().normalize('NFC').toLowerCase();
}

/**
 * Normalizes first, then validates. (`z.email().trim()` would validate the
 * untrimmed value: design D11.1.)
 */
export const EmailSchema = z
  .string()
  .transform(normalizeEmail)
  .pipe(
    z
      .email({ error: 'Enter a valid email address' })
      .max(EMAIL_MAX_LENGTH, { error: 'Email is too long' }),
  );

export const SignUpRequestSchema = z.object({
  email: EmailSchema,
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, {
      error: `Use at least ${PASSWORD_MIN_LENGTH} characters`,
    })
    .max(PASSWORD_MAX_LENGTH, {
      error: `Use at most ${PASSWORD_MAX_LENGTH} characters`,
    }),
});
export type SignUpRequest = z.infer<typeof SignUpRequestSchema>;

/**
 * Sign-in checks only that a password was given (and caps its length, which
 * bounds hashing work): a short password is simply a wrong one (401), not a
 * validation error.
 */
export const SignInRequestSchema = z.object({
  email: EmailSchema,
  password: z
    .string()
    .min(1, { error: 'Enter your password' })
    .max(PASSWORD_MAX_LENGTH, { error: 'Password is too long' }),
});
export type SignInRequest = z.infer<typeof SignInRequestSchema>;

/** The signed-in user, as `GET /auth/me` returns it. */
export const CurrentUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
});
export type CurrentUser = z.infer<typeof CurrentUserSchema>;

/**
 * What sign-up, sign-in and refresh return. The refresh token is never in
 * the body: it travels in an HttpOnly cookie (D4).
 */
export const TokenResponseSchema = z.object({
  /** JWT to send as `Authorization: Bearer <accessToken>`. */
  accessToken: z.string().min(1),
  /** Seconds until the access token expires. */
  expiresIn: z.int().positive(),
  user: CurrentUserSchema,
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;
