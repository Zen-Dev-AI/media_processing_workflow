import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { signIn } from '~/api/auth';
import { AuthForm } from '~/components/auth-form';

export const Route = createFileRoute('/sign-in/')({
  validateSearch: z.object({ redirect: z.string().optional() }),
  component: SignInPage,
});

function SignInPage() {
  const { redirect } = Route.useSearch();
  return (
    <AuthForm
      key="signIn"
      mode="signIn"
      redirect={redirect}
      submitRequest={signIn}
    />
  );
}
