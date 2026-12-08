import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';
import { session } from '~/auth/session';

/**
 * Pathless layout for pages that need a signed-in user (add-authentication
 * D9). After a reload nothing is in memory, so it first tries the refresh
 * cookie; only if that fails is the visitor sent to sign in, with the page
 * they asked for to come back to.
 */
export const Route = createFileRoute('/_signed-in')({
  beforeLoad: async ({ location }) => {
    if (session.accessToken || (await session.refresh())) {
      return;
    }
    throw redirect({ to: '/sign-in', search: { redirect: location.href } });
  },
  component: Outlet,
});
