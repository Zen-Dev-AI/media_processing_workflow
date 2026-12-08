import { describe, expect, it } from 'vitest';
import {
  CurrentUserSchema,
  normalizeEmail,
  SignInRequestSchema,
  SignUpRequestSchema,
  TokenResponseSchema,
} from './auth.js';

const valid = { email: 'ada@example.com', password: 'correct horse' };

describe('SignUpRequestSchema', () => {
  it('accepts a valid request', () => {
    expect(SignUpRequestSchema.parse(valid)).toEqual(valid);
  });

  it('normalizes the email by trimming and lower-casing it', () => {
    const parsed = SignUpRequestSchema.parse({
      ...valid,
      email: '  Ada@Example.COM ',
    });
    expect(parsed.email).toBe('ada@example.com');
  });

  it('keeps the password exactly as given', () => {
    const parsed = SignUpRequestSchema.parse({
      ...valid,
      password: ' Spaces Kept ',
    });
    expect(parsed.password).toBe(' Spaces Kept ');
  });

  it.each(['', 'not-an-email', 'ada@', '@example.com', 'ada example@x.com'])(
    'rejects the email %j',
    (email) => {
      expect(SignUpRequestSchema.safeParse({ ...valid, email }).success).toBe(
        false,
      );
    },
  );

  it('rejects an email longer than 254 characters', () => {
    const email = `${'a'.repeat(250)}@example.com`;
    expect(SignUpRequestSchema.safeParse({ ...valid, email }).success).toBe(
      false,
    );
  });

  it.each([
    [7, false],
    [8, true],
    [128, true],
    [129, false],
  ])('a %i character password is accepted: %s', (length, accepted) => {
    const password = 'p'.repeat(length);
    expect(SignUpRequestSchema.safeParse({ ...valid, password }).success).toBe(
      accepted,
    );
  });

  it('rejects missing fields', () => {
    expect(SignUpRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('SignInRequestSchema', () => {
  it('normalizes the email the same way as sign-up', () => {
    const parsed = SignInRequestSchema.parse({
      ...valid,
      email: ' ADA@example.com',
    });
    expect(parsed.email).toBe('ada@example.com');
  });

  it('accepts a short password (it is just a wrong one)', () => {
    expect(
      SignInRequestSchema.safeParse({ ...valid, password: 'short' }).success,
    ).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['129 characters', 'p'.repeat(129)],
  ])('rejects an %s password', (_label, password) => {
    expect(SignInRequestSchema.safeParse({ ...valid, password }).success).toBe(
      false,
    );
  });
});

describe('normalizeEmail', () => {
  it('composes Unicode so equal-looking addresses match', () => {
    // "é" as e + combining acute vs. the precomposed character.
    expect(normalizeEmail('José@example.com')).toBe(
      normalizeEmail('josé@example.com'),
    );
  });
});

describe('TokenResponseSchema', () => {
  const user = {
    id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    email: valid.email,
  };

  it('accepts a token response', () => {
    const body = { accessToken: 'a.b.c', expiresIn: 900, user };
    expect(TokenResponseSchema.parse(body)).toEqual(body);
  });

  it('drops a refresh token from the body', () => {
    const parsed = TokenResponseSchema.parse({
      accessToken: 'a.b.c',
      expiresIn: 900,
      refreshToken: 'secret',
      user,
    });
    expect(parsed).not.toHaveProperty('refreshToken');
  });

  it.each([0, -1, 1.5])('rejects expiresIn %j', (expiresIn) => {
    expect(
      TokenResponseSchema.safeParse({ accessToken: 'a.b.c', expiresIn, user })
        .success,
    ).toBe(false);
  });

  it('rejects a user id that is not a uuid', () => {
    expect(CurrentUserSchema.safeParse({ ...user, id: '42' }).success).toBe(
      false,
    );
  });
});
