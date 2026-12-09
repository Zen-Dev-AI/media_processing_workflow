import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useSyncExternalStore } from 'react';
import { signOut } from '~/api/auth';
import { session } from '~/auth/session';
import { Button } from '~/components/ui/button';

const navLinkProps = {
  className: 'text-sm transition-colors hover:text-foreground',
  activeProps: { className: 'font-medium text-foreground' },
  inactiveProps: { className: 'text-muted-foreground' },
} as const;

/** Outer shell shared by every page: top navigation plus a centered content column. */
export function AppLayout({ children }: { children: ReactNode }) {
  const user = useSyncExternalStore(
    session.subscribe,
    session.getUser,
    () => null,
  );
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  async function onSignOut() {
    // The sign-in ends on the server even if this request fails (for
    // example, the API is down): the local session is cleared regardless.
    await signOut().catch(() => undefined);
    session.clear();
    queryClient.clear();
    await navigate({ to: '/sign-in' });
  }

  return (
    <div className="flex min-h-svh flex-col">
      <header className="border-b bg-background">
        <nav className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-4">
          <Link to="/" className="font-semibold">
            Starter
          </Link>
          <Link to="/jobs" {...navLinkProps}>
            Jobs
          </Link>
          <Link to="/set-aside-events" {...navLinkProps}>
            Set-aside events
          </Link>
          <div className="ml-auto flex items-center gap-3">
            {user ? (
              <>
                <span
                  data-testid="signed-in-email"
                  className="text-sm text-muted-foreground"
                >
                  {user.email}
                </span>
                <Button variant="outline" size="sm" onClick={onSignOut}>
                  Sign out
                </Button>
              </>
            ) : (
              <Link to="/sign-in" {...navLinkProps}>
                Sign in
              </Link>
            )}
          </div>
        </nav>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10">
        {children}
      </main>
    </div>
  );
}
