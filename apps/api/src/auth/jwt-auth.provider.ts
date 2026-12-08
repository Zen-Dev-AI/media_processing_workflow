import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import type { CurrentUser } from '@repo/contracts/auth';
import { UsersRepository } from './users.repository.js';

/**
 * Accepts `Authorization: Bearer <access token>` (add-authentication D2).
 * The base class verifies the signature, `exp`, issuer and audience the
 * module's `accessToken` option signs with; this loads the user, so a token
 * for a deleted user is refused.
 */
@Injectable()
export class JwtAuthProvider extends JwtBearerProvider<CurrentUser> {
  constructor(
    private readonly users: UsersRepository,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected validate(claims: JwtClaims): Promise<CurrentUser | undefined> {
    return claims.sub
      ? this.users.findById(claims.sub)
      : Promise.resolve(undefined);
  }
}
