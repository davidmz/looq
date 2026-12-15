import {
  Alert,
  Button,
  Card,
  Group,
  Loader,
  Modal,
  PasswordInput,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { Backup } from '../api/types.ts';
import { formatBytes } from '../charts/format.ts';
import { fmt, formatTime } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';

/** The Telegram bot of the installation and the backups. */
export function System() {
  const t = useT();
  return (
    <Stack gap="xl">
      <Title order={1} size="h2">
        {t.system.title}
      </Title>
      <Bot />
      <Backups />
    </Stack>
  );
}

function Bot() {
  const t = useT();
  const qc = useQueryClient();
  const [token, setToken] = useState('');
  const [confirm, setConfirm] = useState(false);
  const bot = useQuery({
    queryKey: ['bot'],
    queryFn: () => ok(api.GET('/api/v1/admin/integrations/telegram')),
  });
  const save = useMutation({
    mutationFn: () => ok(api.PUT('/api/v1/admin/integrations/telegram', { body: { token } })),
    onSuccess: (saved) => {
      setToken('');
      qc.setQueryData(['bot'], saved);
      qc.invalidateQueries({ queryKey: ['telegram'] });
    },
  });
  const remove = useMutation({
    mutationFn: () => ok(api.DELETE('/api/v1/admin/integrations/telegram')),
    onSuccess: () => {
      setConfirm(false);
      qc.invalidateQueries({ queryKey: ['bot'] });
      qc.invalidateQueries({ queryKey: ['telegram'] });
    },
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Card withBorder padding="md">
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t.system.telegram}
        </Title>
        {bot.isPending && <Loader size="sm" />}
        {bot.data && (
          <Text data-testid="bot-state">
            {bot.data.configured
              ? fmt(t.system.botConfigured, { bot: bot.data.bot ?? '' })
              : t.system.botNone}
          </Text>
        )}
        <form onSubmit={submit}>
          <Stack gap="sm">
            <PasswordInput
              label={t.system.botToken}
              description={t.system.botTokenHint}
              autoComplete="off"
              required
              value={token}
              onChange={(e) => setToken(e.currentTarget.value)}
            />
            {save.isError && (
              <Alert color="red" role="alert">
                {errorText(t, save.error)}
              </Alert>
            )}
            <Group gap="xs">
              <Button type="submit" loading={save.isPending}>
                {t.system.botSave}
              </Button>
              {bot.data?.configured && (
                <Button variant="light" color="red" onClick={() => setConfirm(true)}>
                  {t.system.botRemove}
                </Button>
              )}
            </Group>
          </Stack>
        </form>
      </Stack>
      <Modal opened={confirm} onClose={() => setConfirm(false)} title={t.system.botRemove}>
        <Stack>
          <Text size="sm">{t.system.botRemoveText}</Text>
          {remove.isError && (
            <Alert color="red" role="alert">
              {errorText(t, remove.error)}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" color="gray" onClick={() => setConfirm(false)}>
              {t.system.cancel}
            </Button>
            <Button color="red" loading={remove.isPending} onClick={() => remove.mutate()}>
              {t.system.botRemove}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}

function Backups() {
  const t = useT();
  const qc = useQueryClient();
  const backups = useQuery({
    queryKey: ['backups'],
    queryFn: () => ok(api.GET('/api/v1/admin/backups')),
  });
  const create = useMutation({
    mutationFn: () => ok(api.POST('/api/v1/admin/backups')),
    onSuccess: () => {
      notifications.show({ message: t.system.backupNow });
      qc.invalidateQueries({ queryKey: ['backups'] });
    },
  });
  return (
    <section>
      <Group justify="space-between" mb="sm" wrap="nowrap" gap="sm">
        <Title order={2} size="h4">
          {t.system.backups}
        </Title>
        <Button loading={create.isPending} onClick={() => create.mutate()}>
          {t.system.backupNow}
        </Button>
      </Group>
      {(create.isError || backups.isError) && (
        <Alert color="red" role="alert" mb="sm">
          {errorText(t, create.error ?? backups.error)}
        </Alert>
      )}
      {backups.isPending && <Loader size="sm" />}
      {backups.data?.items.length === 0 && <Text c="dimmed">{t.system.noBackups}</Text>}
      <Stack gap="xs" data-testid="backups">
        {backups.data?.items.map((b) => (
          <BackupRow key={b.id} backup={b} />
        ))}
      </Stack>
    </section>
  );
}

function BackupRow({ backup }: { backup: Backup }) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const verify = useMutation({
    mutationFn: () =>
      ok(api.POST('/api/v1/admin/backups/{id}/verify', { params: { path: { id: backup.id } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['backups'] }),
  });
  const v = backup.verify;
  const counts = Object.entries(backup.counts)
    .map(([k, n]) => `${k}: ${n}`)
    .join(', ');
  return (
    <Card withBorder padding="sm" data-backup={backup.id}>
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
        <div style={{ minWidth: 0 }}>
          <Text fw={600} truncate>
            {backup.id}
          </Text>
          <Text size="sm" c="dimmed">
            {backup.kind === 'auto' ? t.system.auto : t.system.manual} ·{' '}
            {formatTime(backup.createdAt, locale)} · {formatBytes(backup.size, locale)}
          </Text>
          {counts && (
            <Text size="xs" c="dimmed">
              {counts}
            </Text>
          )}
          <Text size="sm" c={v && !v.ok ? 'red' : undefined} data-testid="verify-state">
            {v === null
              ? t.system.notVerified
              : fmt(v.ok ? t.system.verified : t.system.verifyFailed, {
                  time: formatTime(v.at, locale),
                })}
          </Text>
          {v &&
            !v.ok &&
            v.errors.map((e) => (
              <Text size="xs" c="red" key={e}>
                {e}
              </Text>
            ))}
        </div>
        <Button variant="light" loading={verify.isPending} onClick={() => verify.mutate()}>
          {t.system.verify}
        </Button>
      </Group>
      {verify.isError && (
        <Alert color="red" mt="xs" role="alert">
          {errorText(t, verify.error)}
        </Alert>
      )}
    </Card>
  );
}
