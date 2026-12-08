import { CurrentUser } from '@nestjs/authentication';
import { Controller, Get } from '@nestjs/common';
import type { CurrentUser as User } from '@repo/contracts/auth';
import { ZodSerializerDto } from 'nestjs-zod';
import { CurrentUserDto } from './dto/auth.dto.js';

@Controller('auth')
export class AuthController {
  /** The signed-in user. */
  @Get('me')
  @ZodSerializerDto(CurrentUserDto)
  me(@CurrentUser() user: User): CurrentUserDto {
    return user;
  }
}
