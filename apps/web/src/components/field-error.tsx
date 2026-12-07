import { getErrorMessage } from '~/lib/helpers';

/** Renders TanStack Form field errors (Standard Schema issues or strings). */
export function FieldError({ errors }: { errors: readonly unknown[] }) {
  if (errors.length === 0) {
    return null;
  }
  return (
    <p role="alert" className="text-sm text-destructive">
      {errors
        .map((error) => getErrorMessage(error, 'Invalid value'))
        .join(', ')}
    </p>
  );
}
