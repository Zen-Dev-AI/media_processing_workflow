import {
  AuthenticationStorage,
  type RefreshTokenRecord,
  type RefreshTokenStore,
} from '@nestjs/authentication';
import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  type Database,
  eq,
  isNull,
  lt,
  type RefreshTokenRow,
  refreshTokens,
} from '@repo/db';
import { DRIZZLE_DB } from '../db/database.module.js';

/**
 * Rotating refresh tokens in Postgres (add-authentication D3). Every
 * once-only decision is one conditional statement, so it holds with several
 * API instances: spending a token is `UPDATE ... WHERE used_at IS NULL
 * RETURNING`, never a read and then a write.
 *
 * Revoking a family marks every row in it, and a family counts as revoked
 * when any of its rows is. A successor saved after the revoke (a refresh
 * that lost the race to a reuse) still finds its family revoked.
 *
 * Registers itself with the package's storage registry, as the package
 * documents, so `TokenService` uses it instead of the in-memory default.
 */
@Injectable()
export class DrizzleRefreshTokenStore implements RefreshTokenStore {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: Database,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ refreshTokens: this });
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const [row] = await this.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.id, id));
    return row && toRecord(row);
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    // Keep the table bounded: a family past its absolute expiry can never be
    // refreshed again, so its rows (and its revocation) no longer matter.
    // `createdAt` is TokenService's clock, which the store must use.
    await this.db
      .delete(refreshTokens)
      .where(lt(refreshTokens.familyExpiresAt, record.createdAt));
    await this.db.insert(refreshTokens).values({
      id: record.id,
      familyId: record.familyId,
      userId: record.userId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      familyExpiresAt: record.familyExpiresAt,
      usedAt: record.usedAt ?? null,
      claims: record.claims ?? null,
    });
  }

  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    const spent = await this.db
      .update(refreshTokens)
      .set({ usedAt: at })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.usedAt)))
      .returning({ id: refreshTokens.id });
    return spent.length === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revoked: true })
      .where(eq(refreshTokens.familyId, familyId));
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.familyId, familyId),
          eq(refreshTokens.revoked, true),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revoked: true })
      .where(eq(refreshTokens.userId, userId));
  }
}

/** Optional fields come back absent, never `null` (the store contract). */
function toRecord(row: RefreshTokenRow): RefreshTokenRecord {
  return {
    id: row.id,
    familyId: row.familyId,
    userId: row.userId,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    familyExpiresAt: row.familyExpiresAt,
    ...(row.usedAt && { usedAt: row.usedAt }),
    ...(row.claims && { claims: row.claims }),
  };
}
