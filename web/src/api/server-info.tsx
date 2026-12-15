// Server info (CLIENT.md): installation settings and the API major version check.
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useT } from '../i18n/i18n.tsx';
import { FullScreenLoader, FullScreenMessage } from '../ui/FullScreen.tsx';
import { api, ok } from './client.ts';

/** The API major version this client is built for. */
export const API_MAJOR = '1';

export const apiCompatible = (apiVersion: string) => apiVersion.split('.')[0] === API_MAJOR;

export const useServerInfo = () =>
  useQuery({
    queryKey: ['server-info'],
    queryFn: () => ok(api.GET('/api/v1/server-info')),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Shows the app only when the server answers and speaks the same API version. */
export function ServerGate({ children }: { children: ReactNode }) {
  const t = useT();
  const info = useServerInfo();
  if (info.isPending) return <FullScreenLoader />;
  if (info.isError) {
    return (
      <FullScreenMessage
        text={t.server.unavailable}
        action={t.common.retry}
        onAction={() => info.refetch()}
      />
    );
  }
  if (!apiCompatible(info.data.apiVersion)) {
    return (
      <FullScreenMessage
        text={t.server.outdated}
        action={t.server.reload}
        onAction={() => location.reload()}
      />
    );
  }
  return children;
}
