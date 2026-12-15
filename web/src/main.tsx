import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
// fonts are bundled: an installation must not call third-party services
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import './ui/theme.css';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { ApiError, loginUrl, reaction } from './api/errors.ts';
import { ServerGate } from './api/server-info.tsx';
import { I18nProvider } from './i18n/i18n.tsx';
import { router } from './routes.tsx';
import { theme } from './ui/theme.ts';

// The session ended (logout elsewhere, password change, disabled user): back to login, returning here.
function onError(err: unknown) {
  if (reaction(err) !== 'login') return;
  const { pathname, search } = router.state.location;
  if (pathname === '/login') return;
  router.navigate(loginUrl(pathname, search), { replace: true });
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'server-info' });
}

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    // a 4xx will not fix itself; retry only network and server failures
    queries: { retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 3 },
  },
});

// biome-ignore lint/style/noNonNullAssertion: the element is in index.html
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="auto">
      <Notifications position="top-center" />
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <ServerGate>
            <RouterProvider router={router} />
          </ServerGate>
        </I18nProvider>
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
