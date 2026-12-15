import { ActionIcon, Button, Group, Menu, Text, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import { fmt } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { BellIcon, BellOffIcon } from '../ui/icons.tsx';
import { activeMute, type MuteLength, muteUntil, untilText } from './mute.ts';

/** The mutes of the user and what turns one on or off, for a host or one of its fields. */
function useMute(hostId: string, graph?: string, field?: string) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const mutes = useQuery({ queryKey: ['mutes'], queryFn: () => ok(api.GET('/api/v1/me/mutes')) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['mutes'] });
  const onError = (err: unknown) =>
    notifications.show({ color: 'red', message: errorText(t, err) });
  const mute = useMutation({
    mutationFn: (length: MuteLength) =>
      ok(
        api.POST('/api/v1/me/mutes', {
          body: {
            host: hostId,
            ...(graph && field ? { graph, field } : {}),
            until: muteUntil(length, Math.floor(Date.now() / 1000)),
          },
        }),
      ),
    onSuccess: refresh,
    onError,
  });
  const unmute = useMutation({
    mutationFn: (id: number) =>
      ok(api.DELETE('/api/v1/me/mutes/{id}', { params: { path: { id } } })),
    onSuccess: refresh,
    onError,
  });

  const now = Math.floor(Date.now() / 1000);
  const current = activeMute(mutes.data?.items ?? [], hostId, now, graph, field);
  return { t, locale, now, current, mute, unmute };
}

type Mute = ReturnType<typeof useMute>;

/** The line that says notifications are off and until when, with the way to turn them on; nothing while they are on. */
function MutedLine({ m: { t, locale, now, current, unmute } }: { m: Mute }) {
  if (!current) return null;
  return (
    <Group gap="sm" data-testid="mute-status">
      <Text size="sm">
        {current.until === null
          ? t.me.mutedForever
          : fmt(t.me.mutedUntil, { time: untilText(current.until, now, locale) })}
      </Text>
      <Button
        variant="light"
        size="compact-sm"
        color="gray"
        loading={unmute.isPending}
        onClick={() => unmute.mutate(current.id)}
      >
        {t.me.unmute}
      </Button>
    </Group>
  );
}

/** Under the host's title: says that notifications are off, and until when. */
export function MuteStatus({ hostId }: { hostId: string }) {
  return <MutedLine m={useMute(hostId)} />;
}

/**
 * Notifications are on by default; this turns them off for a host, or for one field when graph and
 * field are given: the button until cancelled, its arrow for an hour or a day. While they are off it
 * says until when and offers to turn them back on.
 */
export function MuteMenu({
  hostId,
  graph,
  field,
  label,
  compact,
}: {
  hostId: string;
  graph?: string;
  field?: string;
  label?: string;
  /** A bell icon for the host page: the menu offers until-cancelled, an hour, a day; a muted bell turns them on. */
  compact?: boolean;
}) {
  const m = useMute(hostId, graph, field);
  const { t, current, mute, unmute } = m;
  if (compact) {
    if (current) {
      return (
        <Tooltip label={t.me.unmuteNotifications}>
          <ActionIcon
            variant="subtle"
            color="gray"
            size="lg"
            aria-label={t.me.unmuteNotifications}
            loading={unmute.isPending}
            onClick={() => unmute.mutate(current.id)}
          >
            <BellOffIcon />
          </ActionIcon>
        </Tooltip>
      );
    }
    return (
      <Menu position="bottom-end">
        <Menu.Target>
          <Tooltip label={t.me.mute}>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="lg"
              aria-label={t.me.mute}
              loading={mute.isPending}
            >
              <BellIcon />
            </ActionIcon>
          </Tooltip>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item onClick={() => mute.mutate('forever')}>{t.me.muteForever}</Menu.Item>
          <Menu.Item onClick={() => mute.mutate('hour')}>{t.me.muteHour}</Menu.Item>
          <Menu.Item onClick={() => mute.mutate('day')}>{t.me.muteDay}</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    );
  }
  if (current) return <MutedLine m={m} />;
  // a split button: the main part turns notifications off until cancelled, the arrow offers a period
  return (
    <Button.Group>
      <Button
        variant="light"
        color="gray"
        loading={mute.isPending}
        onClick={() => mute.mutate('forever')}
      >
        {label ?? t.me.mute}
      </Button>
      <Menu position="bottom-end">
        <Menu.Target>
          <Button
            variant="light"
            color="gray"
            px="xs"
            aria-label={t.me.muteFor}
            disabled={mute.isPending}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item onClick={() => mute.mutate('hour')}>{t.me.muteHour}</Menu.Item>
          <Menu.Item onClick={() => mute.mutate('day')}>{t.me.muteDay}</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Button.Group>
  );
}
