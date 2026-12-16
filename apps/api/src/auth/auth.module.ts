import { AuthenticationModule } from '@nestjs/authentication';
import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import type { EnvConfig } from '../config/env.schema.js';
import './auth-types.js';
import { AuthController } from './auth.controller.js';
import { DevUserSeeder } from './dev-user.seeder.js';
import { DrizzleRefreshTokenStore } from './drizzle-refresh-token.store.js';
import { JwtAuthProvider } from './jwt-auth.provider.js';
import { RefreshCookie } from './refresh-cookie.js';
import { UsersRepository } from './users.repository.js';

/**
 * Authentication (add-authentication D1–D6). The package's global guard
 * makes every route require a valid access token; `@Public()` opts a route
 * out. Access tokens are HS256 JWTs; refresh tokens rotate and live in
 * Postgres (`DrizzleRefreshTokenStore`).
 */
@Module({
  imports: [
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => {
        const refreshTtl = config.get('REFRESH_TOKEN_TTL', { infer: true });
        return {
          accessToken: {
            key: config.get('JWT_SECRET', { infer: true }),
            issuer: config.get('JWT_ISSUER', { infer: true }),
            audience: config.get('JWT_AUDIENCE', { infer: true }),
            ttl: config.get('ACCESS_TOKEN_TTL', { infer: true }),
          },
          // One token and the whole sign-in both last REFRESH_TOKEN_TTL (D11.2).
          refreshToken: { ttl: refreshTtl, absoluteTtl: refreshTtl },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [
    UsersRepository,
    DrizzleRefreshTokenStore,
    JwtAuthProvider,
    RefreshCookie,
    DevUserSeeder,
  ],
  exports: [UsersRepository],
})
export class AuthModule implements NestModule {
  // Only the auth routes read cookies (the refresh token's); the rest of the
  // API authenticates with the bearer header alone.
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(cookieParser()).forRoutes(AuthController);
  }
}
