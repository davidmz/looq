import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { api, ok } from '../api/client.ts';
import { loginUrl, reaction } from '../api/errors.ts';
import { useLocale } from '../i18n/i18n.tsx';
import { FullScreenLoader } from '../ui/FullScreen.tsx';
import { NotFound } from '../ui/NotFound.tsx';
import { StatusFavicon } from '../ui/StatusFavicon.tsx';

export const useMe = () =>
  useQuery({
    queryKey: ['me'],
    queryFn: () => ok(api.GET('/api/v1/me')),
    staleTime: 60_000,
  });

/** Drops everything the previous user could see; server-info does not depend on the user. */
export function forgetSession(qc: QueryClient) {
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'server-info' });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => ok(api.POST('/api/v1/auth/logout')),
    onSettled: () => forgetSession(qc),
  });
}

/** Pages behind the login: an expired session goes to /login and comes back after it. */
export function RequireAuth() {
  const me = useMe();
  const { pathname, search } = useLocation();
  const { locale, setLocale } = useLocale();
  const userLocale = me.data?.locale;
  useEffect(() => {
    if (userLocale && userLocale !== locale) setLocale(userLocale);
  }, [userLocale, locale, setLocale]);
  if (me.isPending) return <FullScreenLoader />;
  if (me.isError) {
    if (reaction(me.error) === 'login') return <Navigate to={loginUrl(pathname, search)} replace />;
    throw me.error;
  }
  return (
    <>
      <StatusFavicon />
      <Outlet />
    </>
  );
}

/** The server decides what an administrator may do; this only hides screens that would be refused. */
export const useIsAdmin = () => useMe().data?.role === 'admin';

/** Admin-only routes: others see "not found", as the server would answer them. */
export function RequireAdmin() {
  const admin = useIsAdmin();
  return admin ? <Outlet /> : <NotFound />;
}
