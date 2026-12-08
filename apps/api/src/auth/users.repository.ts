import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { CurrentUser } from '@repo/contracts/auth';
import { type Database, eq, users } from '@repo/db';
import { DRIZZLE_DB } from '../db/database.module.js';

/** A user with the password hash: only for checking a sign-in. */
export interface UserCredentials extends CurrentUser {
  passwordHash: string;
}

export const EMAIL_TAKEN_MESSAGE = 'An account with this email already exists';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNIQUE_VIOLATION = '23505';

/**
 * The `users` table (add-authentication D7). Emails arrive normalized by the
 * contract schemas. Only `findCredentialsByEmail()` returns the password
 * hash, so no other caller (a route, a log line) can leak it.
 */
@Injectable()
export class UsersRepository {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Database) {}

  /** Creates the account; a taken email is a 409. */
  async create(email: string, passwordHash: string): Promise<CurrentUser> {
    try {
      const [user] = await this.db
        .insert(users)
        .values({ email, passwordHash })
        .returning({ id: users.id, email: users.email });
      if (!user) {
        throw new Error('UsersRepository.create: insert returned no row');
      }
      return user;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(EMAIL_TAKEN_MESSAGE);
      }
      throw error;
    }
  }

  /** `undefined` for an unknown id, including one that is not a uuid (a forged `sub`). */
  async findById(id: string): Promise<CurrentUser | undefined> {
    if (!UUID.test(id)) {
      return undefined;
    }
    const [user] = await this.db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, id));
    return user;
  }

  async findCredentialsByEmail(
    email: string,
  ): Promise<UserCredentials | undefined> {
    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(eq(users.email, email));
    return user;
  }
}

/** Postgres error 23505, which Drizzle may wrap in a query error's `cause`. */
function isUniqueViolation(error: unknown): boolean {
  for (let e = error; e instanceof Error; e = e.cause) {
    if ((e as { code?: unknown }).code === UNIQUE_VIOLATION) {
      return true;
    }
  }
  return false;
}
