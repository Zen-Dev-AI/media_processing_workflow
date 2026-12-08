import type { CurrentUser } from '@repo/contracts/auth';

// Types `@CurrentUser()` and `AuthenticationResult.user` as our user.
declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: CurrentUser;
  }
}
