import { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';
import { setSignedOutHandler } from './api/client';
import { routeTree } from './generated/routeTree.gen';

export function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: false,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: {
      queryClient,
    },
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
  });

  // A request found the sign-in ended (the refresh failed): drop cached data
  // and ask the user to sign in, coming back to where they were.
  setSignedOutHandler(() => {
    queryClient.clear();
    void router.navigate({
      to: '/sign-in',
      search: { redirect: router.state.location.href },
    });
  });

  return router;
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
