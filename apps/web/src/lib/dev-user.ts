export interface SignInDefaults {
  email: string;
  password: string;
}

/**
 * What the sign-in form starts with: the development user from
 * `VITE_DEV_USER_EMAIL` and `VITE_DEV_USER_PASSWORD` in a development build,
 * empty otherwise (add-dev-user D5). A production build replaces
 * `import.meta.env.DEV` with `false` and drops the branch, so it holds
 * neither the code nor the values; the values also live in
 * `.env.development.local`, which `vite build` never reads.
 */
export function devSignInDefaults(): SignInDefaults {
  if (!import.meta.env.DEV) {
    return { email: '', password: '' };
  }
  return {
    email: import.meta.env.VITE_DEV_USER_EMAIL ?? '',
    password: import.meta.env.VITE_DEV_USER_PASSWORD ?? '',
  };
}
