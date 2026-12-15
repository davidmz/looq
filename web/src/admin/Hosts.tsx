import {
  Alert,
  Button,
  Card,
  Group,
  Loader,
  Modal,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { Link } from 'react-router';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { Host } from '../api/types.ts';
import { fmt, formatCountry, formatTime } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { StatusBadge } from '../ui/StatusBadge.tsx';
import { TokenCard } from './TokenCard.tsx';

type View = 'active' | 'archived' | 'trash';

/** All hosts for an administrator: active, archived, trash, and adding a new one. */
export function Hosts() {
  const t = useT();
  const [view, setView] = useState<View>('active');
  const [adding, setAdding] = useState(false);
  const hosts = useQuery({
    queryKey: ['admin-hosts', view],
    queryFn: () =>
      ok(
        api.GET('/api/v1/hosts', {
          params: {
            query:
              view === 'archived' ? { archived: true } : view === 'trash' ? { deleted: true } : {},
          },
        }),
      ),
  });
  const items = hosts.data?.items ?? [];
  return (
    <Stack gap="md">
      <Group justify="space-between" wrap="nowrap">
        <Title order={1} size="h2">
          {t.manage.hostsTitle}
        </Title>
        <Button onClick={() => setAdding(true)}>{t.manage.addHost}</Button>
      </Group>
      <SegmentedControl
        fullWidth
        value={view}
        onChange={(v) => setView(v as View)}
        data={[
          { value: 'active', label: t.manage.tabActive },
          { value: 'archived', label: t.manage.tabArchived },
          { value: 'trash', label: t.manage.tabTrash },
        ]}
      />
      {hosts.isError && (
        <Alert color="red" role="alert">
          {errorText(t, hosts.error)}
        </Alert>
      )}
      {hosts.isPending && <Loader />}
      {hosts.data && items.length === 0 && (
        <Text c="dimmed">
          {view === 'trash'
            ? t.manage.trashEmpty
            : view === 'archived'
              ? t.manage.archiveEmpty
              : t.manage.hostsEmpty}
        </Text>
      )}
      <Stack gap="xs" data-testid="host-rows">
        {items.map((h) => (
          <HostRow key={h.id} host={h} trash={view === 'trash'} />
        ))}
      </Stack>
      <AddHost opened={adding} onClose={() => setAdding(false)} />
    </Stack>
  );
}

function HostRow({ host, trash }: { host: Host; trash: boolean }) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const restore = useMutation({
    mutationFn: () =>
      ok(api.POST('/api/v1/hosts/{id}/restore', { params: { path: { id: host.id } } })),
    onSuccess: () => {
      notifications.show({ message: t.manage.restored });
      qc.invalidateQueries({ queryKey: ['admin-hosts'] });
      qc.invalidateQueries({ queryKey: ['hosts'] });
    },
  });
  return (
    <Card withBorder padding="sm" data-host={host.name}>
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <div style={{ minWidth: 0 }}>
          {trash ? (
            <Text fw={600} truncate>
              {host.name}
            </Text>
          ) : (
            <Text
              component={Link}
              to={`/hosts/${host.id}/settings`}
              fw={600}
              truncate
              c="inherit"
              className="tap"
            >
              {host.name}
            </Text>
          )}
          <Text size="sm" c="dimmed" truncate>
            {[
              host.group?.name ?? t.home.noGroup,
              host.ip,
              formatCountry(host.country, locale),
              trash && host.deletedAt
                ? fmt(t.manage.deletedAt, { time: formatTime(host.deletedAt, locale) })
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </div>
        {trash ? (
          <Button variant="light" loading={restore.isPending} onClick={() => restore.mutate()}>
            {t.manage.restore}
          </Button>
        ) : (
          <StatusBadge status={host.status ?? 'unknown'} />
        )}
      </Group>
      {restore.isError && (
        <Alert color="red" mt="xs" role="alert">
          {errorText(t, restore.error)}
        </Alert>
      )}
    </Card>
  );
}

function AddHost({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const groups = useQuery({
    queryKey: ['groups'],
    queryFn: () => ok(api.GET('/api/v1/groups')),
    enabled: opened,
  });
  const create = useMutation({
    mutationFn: () =>
      ok(api.POST('/api/v1/hosts', { body: { name, ...(groupId ? { groupId } : {}) } })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-hosts'] });
      qc.invalidateQueries({ queryKey: ['hosts'] });
      qc.invalidateQueries({ queryKey: ['groups'] });
    },
  });
  const close = () => {
    // the agent may have reported while the token card was open
    qc.invalidateQueries({ queryKey: ['admin-hosts'] });
    create.reset();
    setName('');
    setGroupId(null);
    onClose();
  };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Modal opened={opened} onClose={close} title={t.manage.addHost} fullScreen={false} size="lg">
      {create.data ? (
        <Stack>
          <Text fw={600}>{create.data.host.name}</Text>
          <TokenCard token={create.data.token} hostId={create.data.host.id} />
          <Button onClick={close}>{t.manage.done}</Button>
        </Stack>
      ) : (
        <form onSubmit={submit}>
          <Stack>
            <TextInput
              label={t.manage.hostName}
              required
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <Select
              label={t.manage.hostGroup}
              placeholder={t.manage.noGroupOption}
              clearable
              data={(groups.data?.items ?? []).map((g) => ({ value: g.id, label: g.name }))}
              value={groupId}
              onChange={setGroupId}
            />
            {create.isError && (
              <Alert color="red" role="alert">
                {errorText(t, create.error)}
              </Alert>
            )}
            <Group justify="flex-end">
              <Button variant="subtle" color="gray" onClick={close}>
                {t.manage.cancel}
              </Button>
              <Button type="submit" loading={create.isPending}>
                {t.manage.create}
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
}
