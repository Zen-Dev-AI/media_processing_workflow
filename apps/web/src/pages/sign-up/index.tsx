import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { signUp } from '~/api/auth';
import { AuthForm } from '~/components/auth-form';

export const Route = createFileRoute('/sign-up/')({
  validateSearch: z.object({ redirect: z.string().optional() }),
  component: SignUpPage,
});

function SignUpPage() {
  const { redirect } = Route.useSearch();
  return (
    <AuthForm
      key="signUp"
      mode="signUp"
      redirect={redirect}
      submitRequest={signUp}
    />
  );
}
