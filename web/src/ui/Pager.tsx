import { Button, Group, Text } from '@mantine/core';
import { pageLabel } from '../host/events.ts';
import { useT } from '../i18n/i18n.tsx';

/** Newer / older buttons with the "21–40 of 95" counter; hidden when everything fits one page. */
export function Pager({
  offset,
  count,
  total,
  pageSize,
  onOffset,
}: {
  offset: number;
  count: number;
  total: number;
  pageSize: number;
  onOffset: (offset: number) => void;
}) {
  const t = useT();
  if (total <= pageSize) return null;
  return (
    <Group justify="space-between" mt="sm" wrap="nowrap">
      <Button
        variant="light"
        disabled={offset === 0}
        onClick={() => onOffset(Math.max(0, offset - pageSize))}
      >
        {t.events.prev}
      </Button>
      <Text size="sm" c="dimmed" data-testid="events-page">
        {pageLabel(t, offset, count, total)}
      </Text>
      <Button
        variant="light"
        disabled={offset + pageSize >= total}
        onClick={() => onOffset(offset + pageSize)}
      >
        {t.events.next}
      </Button>
    </Group>
  );
}
