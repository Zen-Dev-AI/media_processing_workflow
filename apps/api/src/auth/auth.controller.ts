import {
  CurrentUser,
  PasswordHasher,
  Public,
  TokenService,
} from '@nestjs/authentication';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  SerializeOptions,
  UnauthorizedException,
} from '@nestjs/common';
import {
  type CurrentUser as User,
  CurrentUserSchema,
  type SignInRequest,
  SignInRequestSchema,
  type SignUpRequest,
  SignUpRequestSchema,
  type TokenResponse,
  TokenResponseSchema,
} from '@repo/contracts/auth';
import type { Request, Response } from 'express';
import { RefreshCookie } from './refresh-cookie.js';
import { UsersRepository } from './users.repository.js';

/** One message for a wrong password and an unknown email (specs: Sign in). */
export const SIGN_IN_FAILED_MESSAGE = 'Email or password is wrong';
export const NO_REFRESH_TOKEN_MESSAGE = 'No refresh token';

/**
 * Sign-up, sign-in, refresh and sign-out (add-authentication D4). The
 * package's `TokenService` returns the refresh token in its result; these
 * routes move it into the HttpOnly cookie and never put it in a body.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly users: UsersRepository,
    private readonly passwords: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly cookie: RefreshCookie,
  ) {}

  @Public()
  @Post('sign-up')
  @HttpCode(201)
  @SerializeOptions({ schema: TokenResponseSchema })
  async signUp(
    @Body({ schema: SignUpRequestSchema }) body: SignUpRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenResponse> {
    const passwordHash = await this.passwords.hash(body.password);
    const user = await this.users.create(body.email, passwordHash);
    return this.signIn(user, res);
  }

  @Public()
  @Post('token')
  @HttpCode(200)
  @SerializeOptions({ schema: TokenResponseSchema })
  async token(
    @Body({ schema: SignInRequestSchema }) body: SignInRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenResponse> {
    const found = await this.users.findCredentialsByEmail(body.email);
    // Verified even for an unknown email (a dummy hash), so the timing does
    // not reveal which emails have accounts.
    const valid = await this.passwords.verify(
      body.password,
      found?.passwordHash,
    );
    if (!found || !valid) {
      throw new UnauthorizedException(SIGN_IN_FAILED_MESSAGE);
    }
    return this.signIn({ id: found.id, email: found.email }, res);
  }

  @Public()
  @Post('token/refresh')
  @HttpCode(200)
  @SerializeOptions({ schema: TokenResponseSchema })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenResponse> {
    const refreshToken = this.cookie.read(req);
    if (!refreshToken) {
      throw new UnauthorizedException(NO_REFRESH_TOKEN_MESSAGE);
    }
    // Throws RefreshTokenError (invalid, expired, reused) -> 401; a reuse
    // revokes the whole family first.
    const pair = await this.tokens.refresh(refreshToken);
    const user = await this.users.findById(subjectOf(pair.accessToken));
    if (!user) {
      // The account was deleted after this sign-in started.
      throw new UnauthorizedException('Refresh token invalid');
    }
    this.cookie.set(res, pair.refreshToken);
    return { accessToken: pair.accessToken, expiresIn: pair.expiresIn, user };
  }

  /** Signs out this browser: revokes its refresh token family. Always 204. */
  @Public()
  @Post('token/revoke')
  @HttpCode(204)
  async revoke(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const refreshToken = this.cookie.read(req);
    if (refreshToken) {
      // `false` for an unknown token: not revealed (RFC 7009).
      await this.tokens.revoke(refreshToken);
    }
    this.cookie.clear(res);
  }

  /** The signed-in user. */
  @Get('me')
  @SerializeOptions({ schema: CurrentUserSchema })
  me(@CurrentUser() user: User): User {
    return user;
  }

  private async signIn(user: User, res: Response): Promise<TokenResponse> {
    const issued = await this.tokens.issue(user.id, { method: 'password' });
    this.cookie.set(res, issued.refreshToken);
    return {
      accessToken: issued.accessToken,
      expiresIn: issued.expiresIn,
      user,
    };
  }
}

/** The `sub` of an access token this API has just signed. */
function subjectOf(accessToken: string): string {
  const payload = accessToken.split('.')[1] ?? '';
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
    sub?: unknown;
  };
  return typeof claims.sub === 'string' ? claims.sub : '';
}
