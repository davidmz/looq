import { Badge } from '@mantine/core';
import { useT } from '../i18n/i18n.tsx';
import { STATUS_COLOR, type Status } from './theme.ts';

/**
 * Status as a colored word: the color never carries the meaning alone. `quietOk` drops the badge
 * for the default state, so that on graphs only a problem stands out.
 */
export function StatusBadge({ status, quietOk }: { status: Status; quietOk?: boolean }) {
  const t = useT();
  if (quietOk && status === 'ok') return null;
  if (status === 'ok') {
    return (
      <Badge
        color={STATUS_COLOR.ok}
        variant="light"
        circle
        aria-label={t.status.ok}
        title={t.status.ok}
        style={{
          '--badge-height': '14px',
          margin: 3,
          backgroundColor: `color-mix(in srgb, var(--mantine-color-${STATUS_COLOR.ok}-filled) 70%, transparent)`,
        }}
      />
    );
  }
  return (
    <Badge color={STATUS_COLOR[status]} variant="filled">
      {t.status[status]}
    </Badge>
  );
}
