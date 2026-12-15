import {
  ConflictException,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PasswordHasher } from '@nestjs/authentication';
import type { EnvConfig } from '../config/env.schema.js';
import { UsersRepository } from './users.repository.js';

/**
 * Makes sure the development user from `DEV_USER_EMAIL` and
 * `DEV_USER_PASSWORD` exists, so a database reset never costs a sign-up
 * (add-dev-user). Runs during `app.init()`, before the API listens.
 *
 * - Only when `NODE_ENV` is `development` and both settings are set; env
 *   validation already refuses them in production (D2).
 * - Creates the account if it is missing and never touches an existing one,
 *   its password included (D3).
 * - Lets errors through, so a missing `users` table stops startup with its
 *   real cause (D4). Never logs the password or its hash.
 */
@Injectable()
export class DevUserSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger(DevUserSeeder.name);

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly users: UsersRepository,
    private readonly passwords: PasswordHasher,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.get('NODE_ENV', { infer: true }) !== 'development') {
      return;
    }
    const email = this.config.get('DEV_USER_EMAIL', { infer: true });
    const password = this.config.get('DEV_USER_PASSWORD', { infer: true });
    if (email === undefined || password === undefined) {
      return;
    }

    if (await this.users.findCredentialsByEmail(email)) {
      this.logger.log(`Development user ${email} already exists`);
      return;
    }
    const passwordHash = await this.passwords.hash(password);
    try {
      await this.users.create(email, passwordHash);
    } catch (error) {
      // Another process (a second instance, a restart) created it first.
      if (error instanceof ConflictException) {
        this.logger.log(`Development user ${email} already exists`);
        return;
      }
      throw error;
    }
    this.logger.log(`Development user ${email} created`);
  }
}
