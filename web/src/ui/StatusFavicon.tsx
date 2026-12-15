import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api, ok } from '../api/client.ts';
import type { Alerts } from '../api/types.ts';

export type FaviconTone = 'default' | 'warning' | 'critical';

export const FAVICON_HREF: Record<FaviconTone, string> = {
  default: '/favicon.svg',
  warning: '/favicon-warning.svg',
  critical: '/favicon-critical.svg',
};

const REFRESH_MS = 10_000;

/** Worst alert tone for the browser tab favicon: down/critical -> critical, warning -> warning. */
export function worstAlertTone(alerts: Alerts | undefined): FaviconTone {
  if (!alerts) return 'default';
  if (alerts.hosts.length > 0) return 'critical';
  let tone: FaviconTone = 'default';
  for (const s of alerts.series) {
    if (s.state === 'critical') return 'critical';
    if (s.state === 'warning') tone = 'warning';
  }
  return tone;
}

/** Keeps the document favicon in sync with the worst active alert across all authenticated screens. */
export function StatusFavicon() {
  const alerts = useQuery({
    queryKey: ['alerts'],
    queryFn: () => ok(api.GET('/api/v1/alerts')),
    refetchInterval: REFRESH_MS,
    staleTime: REFRESH_MS / 2,
  });
  const tone = worstAlertTone(alerts.data);
  useEffect(() => {
    const href = FAVICON_HREF[tone];
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      link.type = 'image/svg+xml';
      document.head.appendChild(link);
    }
    link.href = href;
  }, [tone]);
  useEffect(() => {
    return () => {
      const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (link) link.href = FAVICON_HREF.default;
    };
  }, []);
  return null;
}
