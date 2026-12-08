import {
  CurrentUserSchema,
  SignInRequestSchema,
  SignUpRequestSchema,
  TokenResponseSchema,
} from '@repo/contracts/auth';
import { createZodDto } from 'nestjs-zod';

export class SignUpRequestDto extends createZodDto(SignUpRequestSchema) {}
export class SignInRequestDto extends createZodDto(SignInRequestSchema) {}
export class TokenResponseDto extends createZodDto(TokenResponseSchema) {}
export class CurrentUserDto extends createZodDto(CurrentUserSchema) {}
