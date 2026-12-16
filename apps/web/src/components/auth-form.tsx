import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  type SignInRequest,
  SignInRequestSchema,
  SignUpRequestSchema,
  type TokenResponse,
} from '@repo/contracts/auth';
import { useForm } from '@tanstack/react-form';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { safeRedirect } from '~/auth/redirect';
import { session } from '~/auth/session';
import { FieldError } from '~/components/field-error';
import { Button } from '~/components/ui/button';
import { Card, CardContent } from '~/components/ui/card';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { devSignInDefaults } from '~/lib/dev-user';
import { getErrorMessage } from '~/lib/helpers';

const MODES = {
  signIn: {
    title: 'Sign in',
    submit: 'Sign in',
    pending: 'Signing in...',
    schema: SignInRequestSchema,
    passwordHint: undefined,
    autoComplete: 'current-password',
    other: { text: 'No account yet?', link: 'Sign up', to: '/sign-up' },
  },
  signUp: {
    title: 'Create an account',
    submit: 'Sign up',
    pending: 'Creating account...',
    schema: SignUpRequestSchema,
    passwordHint: `${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`,
    autoComplete: 'new-password',
    other: {
      text: 'Already have an account?',
      link: 'Sign in',
      to: '/sign-in',
    },
  },
} as const;

/**
 * The sign-in and sign-up form. On success it starts the session and goes to
 * `redirect` (in-app paths only) or the jobs page. On failure it shows the
 * API's message (wrong email or password, email taken, too many attempts)
 * and keeps what was typed.
 */
export function AuthForm({
  mode,
  redirect,
  submitRequest,
}: {
  mode: keyof typeof MODES;
  redirect: string | undefined;
  submitRequest: (body: SignInRequest) => Promise<TokenResponse>;
}) {
  const copy = MODES[mode];
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [submitError, setSubmitError] = useState<string | null>(null);

  const form = useForm({
    // Sign-in starts with the development user in dev builds; sign-up never.
    defaultValues:
      mode === 'signIn' ? devSignInDefaults() : { email: '', password: '' },
    validators: { onSubmit: copy.schema },
    onSubmit: async ({ value }) => {
      setSubmitError(null);
      try {
        const tokens = await submitRequest(value);
        // Never show the previous user's cached data.
        queryClient.clear();
        session.start(tokens);
        await navigate({ to: safeRedirect(redirect) });
      } catch (error) {
        setSubmitError(getErrorMessage(error));
      }
    },
  });

  return (
    <section className="mx-auto flex max-w-sm flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">{copy.title}</h1>
      <Card>
        <CardContent>
          <form
            data-testid={`${mode === 'signIn' ? 'sign-in' : 'sign-up'}-form`}
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void form.handleSubmit();
            }}
          >
            <form.Field name="email">
              {(field) => (
                <div className="grid gap-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    autoComplete="email"
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    aria-invalid={field.state.meta.errors.length > 0}
                  />
                  <FieldError errors={field.state.meta.errors} />
                </div>
              )}
            </form.Field>

            <form.Field name="password">
              {(field) => (
                <div className="grid gap-2">
                  <Label htmlFor="password">Password</Label>
                  <Input
                    id="password"
                    type="password"
                    autoComplete={copy.autoComplete}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    aria-invalid={field.state.meta.errors.length > 0}
                  />
                  {copy.passwordHint && (
                    <p className="text-xs text-muted-foreground">
                      {copy.passwordHint}
                    </p>
                  )}
                  <FieldError errors={field.state.meta.errors} />
                </div>
              )}
            </form.Field>

            {submitError && (
              <p
                role="alert"
                data-testid="auth-error"
                className="text-sm text-destructive"
              >
                {submitError}
              </p>
            )}

            <form.Subscribe selector={(state) => state.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? copy.pending : copy.submit}
                </Button>
              )}
            </form.Subscribe>
          </form>
        </CardContent>
      </Card>
      <p className="text-center text-sm text-muted-foreground">
        {copy.other.text}{' '}
        <Link
          to={copy.other.to}
          search={{ redirect }}
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          {copy.other.link}
        </Link>
      </p>
    </section>
  );
}
