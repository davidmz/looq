import { Alert, Card, Loader, Stack, Text, Title } from '@mantine/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import { fmt, formatTime } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { Pager } from '../ui/Pager.tsx';
import { describeData } from './journal.ts';

const PAGE = 50;

/** The installation's system journal (backups, delivery failures, ...), newest first. */
export function Journal() {
  const t = useT();
  const { locale } = useLocale();
  const [offset, setOffset] = useState(0);
  const events = useQuery({
    queryKey: ['system-events', offset],
    queryFn: () =>
      ok(api.GET('/api/v1/admin/events', { params: { query: { limit: PAGE, offset } } })),
    placeholderData: keepPreviousData,
  });
  const items = events.data?.items ?? [];
  return (
    <Stack gap="md">
      <Title order={1} size="h2">
        {t.system.journalTitle}
      </Title>
      {events.isError && (
        <Alert color="red" role="alert">
          {errorText(t, events.error)}
        </Alert>
      )}
      {events.isPending && <Loader />}
      {events.data && items.length === 0 && <Text c="dimmed">{t.system.journalNone}</Text>}
      <Stack gap="xs" data-testid="journal">
        {items.map((e) => (
          <Card withBorder padding="sm" key={e.id} data-kind={e.kind}>
            <Text fw={600}>{e.kind}</Text>
            <Text size="sm" c="dimmed">
              {formatTime(e.createdAt, locale)} ·{' '}
              {e.actorId === null ? t.system.system : fmt(t.system.actor, { id: e.actorId })}
            </Text>
            {Object.keys(e.data).length > 0 && (
              <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                {describeData(e.data)}
              </Text>
            )}
          </Card>
        ))}
      </Stack>
      <Pager
        offset={offset}
        count={items.length}
        total={events.data?.total ?? 0}
        pageSize={PAGE}
        onOffset={setOffset}
      />
    </Stack>
  );
}
