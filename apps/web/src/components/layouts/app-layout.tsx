import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

const navLinkProps = {
  className: 'text-sm transition-colors hover:text-foreground',
  activeProps: { className: 'font-medium text-foreground' },
  inactiveProps: { className: 'text-muted-foreground' },
} as const;

/** Outer shell shared by every page: top navigation plus a centered content column. */
export function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="border-b bg-background">
        <nav className="mx-auto flex h-14 max-w-2xl items-center gap-6 px-4">
          <Link to="/" className="font-semibold">
            Starter
          </Link>
          <Link to="/todos" {...navLinkProps}>
            Todos
          </Link>
          <Link to="/jobs" {...navLinkProps}>
            Jobs
          </Link>
        </nav>
      </header>
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10">
        {children}
      </main>
    </div>
  );
}
