import { Public } from '@nestjs/authentication';
import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import { type Database, sql } from '@repo/db';
import { DRIZZLE_DB } from '../db/database.module.js';

/** Public: load balancers and uptime checks call it without a token. */
@Public()
@Controller('health')
export class HealthController {
  constructor(@Inject(DRIZZLE_DB) private readonly db: Database) {}

  @Get()
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<{ status: 'ok'; db: 'up' }> {
    try {
      await this.db.execute(sql`SELECT 1`);
      return { status: 'ok', db: 'up' };
    } catch {
      throw new ServiceUnavailableException('Database is unavailable');
    }
  }
}
