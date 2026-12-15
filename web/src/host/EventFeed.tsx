import { Card, Loader, Stack, Text, Title } from '@mantine/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import { REFRESH_MS } from '../home/Home.tsx';
import { formatTime } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { Pager } from '../ui/Pager.tsx';
import { describeEvent } from './events.ts';

const PAGE = 20;

/** The host's state changes, newest first, a page at a time. */
export function EventFeed({
  hostId,
  bases,
}: {
  hostId: string;
  /** Base of each graph by key, to write values as on the charts (events do not carry it). */
  bases: Record<string, 1000 | 1024>;
}) {
  const t = useT();
  const { locale } = useLocale();
  const [offset, setOffset] = useState(0);
  const events = useQuery({
    queryKey: ['events', hostId, offset],
    queryFn: () =>
      ok(api.GET('/api/v1/events', { params: { query: { host: hostId, limit: PAGE, offset } } })),
    placeholderData: keepPreviousData,
    refetchInterval: REFRESH_MS,
  });
  const items = events.data?.items ?? [];
  const total = events.data?.total ?? 0;
  return (
    <section aria-labelledby="events">
      <Title order={2} size="h4" id="events" mb="sm">
        {t.events.title}
      </Title>
      {events.isError && <Text c="red">{errorText(t, events.error)}</Text>}
      {!events.data && !events.isError && <Loader size="sm" />}
      {events.data && items.length === 0 && <Text c="dimmed">{t.events.none}</Text>}
      <Stack gap="xs" data-testid="events">
        {items.map((e) => {
          const d = describeEvent(e, t, locale, e.graph ? bases[e.graph.key] : undefined);
          return (
            <Card withBorder padding="sm" key={e.id}>
              <Text fw={500}>{d.title}</Text>
              <Text size="sm" c="dimmed">
                {formatTime(e.ts, locale)}
                {d.detail ? ` · ${d.detail}` : ''}
              </Text>
            </Card>
          );
        })}
      </Stack>
      <Pager
        offset={offset}
        count={items.length}
        total={total}
        pageSize={PAGE}
        onOffset={setOffset}
      />
    </section>
  );
}
