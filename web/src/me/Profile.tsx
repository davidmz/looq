import {
  Alert,
  Anchor,
  Button,
  Card,
  Code,
  Group,
  Loader,
  PasswordInput,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { api, ifMatch, ok } from '../api/client.ts';
import { errorText, fieldErrors } from '../api/errors.ts';
import { useServerInfo } from '../api/server-info.tsx';
import type { User } from '../api/types.ts';
import { useMe } from '../auth/me.tsx';
import { Conflict } from '../edit/Conflict.tsx';
import { useVersionedSave } from '../edit/useVersionedSave.ts';
import { fmt, formatTime } from '../i18n/format.ts';
import { type Locale, useLocale, useT } from '../i18n/i18n.tsx';
import { muteScope } from './mute.ts';
import { ThemePicker } from './ThemePicker.tsx';

type Patch = {
  name?: string;
  locale?: Locale;
  notifyLevel?: 'warning' | 'critical';
  notifyEmail?: boolean;
  password?: string;
  currentPassword?: string;
};

/** Your own profile: name, language, password, notifications, Telegram, mutes. */
export function Profile() {
  const t = useT();
  const me = useMe();
  if (!me.data) return <Loader />;
  return (
    <Stack gap="xl">
      <Title order={1} size="h2">
        {t.me.title}
      </Title>
      <Details user={me.data} />
      <PasswordForm user={me.data} />
      <Notifications user={me.data} />
      <TelegramLink />
      <Mutes />
    </Stack>
  );
}

/** PATCH /me with the version in the cache; the answer replaces the cached profile. */
function usePatchMe(user: User) {
  const qc = useQueryClient();
  const { setLocale } = useLocale();
  return useMutation({
    mutationFn: (body: Patch) =>
      ok(api.PATCH('/api/v1/me', { params: { header: ifMatch(user.version) }, body })),
    onSuccess: (saved) => {
      qc.setQueryData(['me'], saved);
      setLocale(saved.locale);
    },
    // a stale version: take what the server has now
    onError: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
}

function Details({ user }: { user: User }) {
  const t = useT();
  const qc = useQueryClient();
  const { locale, setLocale } = useLocale();
  const [name, setName] = useState<string | null>(null);
  const save = useVersionedSave<User, string>(
    (value, version) =>
      ok(api.PATCH('/api/v1/me', { params: { header: ifMatch(version) }, body: { name: value } })),
    {
      onSaved: (saved) => {
        qc.setQueryData(['me'], saved);
        setName(null);
        notifications.show({ message: t.me.saved });
      },
      onTakeTheirs: (current) => {
        qc.setQueryData(['me'], current);
        setName(null);
      },
    },
  );
  const lang = usePatchMe(user);
  const shown = name ?? user.name;
  return (
    <Card withBorder padding="md">
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t.me.profile}
        </Title>
        <TextInput label={t.me.email} value={user.email} readOnly />
        <TextInput
          label={t.me.name}
          value={shown}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        {save.conflict && <Conflict onKeepMine={save.keepMine} onTakeTheirs={save.takeTheirs} />}
        {save.error && (
          <Alert color="red" role="alert">
            {errorText(t, save.error)}
          </Alert>
        )}
        <div>
          <Button
            disabled={name === null || name.trim() === '' || name === user.name}
            loading={save.pending}
            onClick={() => save.run(shown, user.version)}
          >
            {t.me.save}
          </Button>
        </div>
        <Select
          label={t.me.language}
          data={[
            { value: 'ru', label: 'Русский' },
            { value: 'en', label: 'English' },
          ]}
          value={locale}
          allowDeselect={false}
          onChange={(v) => {
            if (!v) return;
            setLocale(v as Locale);
            lang.mutate({ locale: v as Locale });
          }}
        />
        <ThemePicker />
      </Stack>
    </Card>
  );
}

function PasswordForm({ user }: { user: User }) {
  const t = useT();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const patch = usePatchMe(user);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    patch.mutate(
      { password: next, currentPassword: current },
      {
        onSuccess: () => {
          setCurrent('');
          setNext('');
          notifications.show({ message: t.me.passwordChanged });
        },
      },
    );
  };
  const fields = fieldErrors(patch.error);
  return (
    <Card withBorder padding="md">
      <form onSubmit={submit}>
        <Stack gap="sm">
          <Title order={2} size="h4">
            {t.me.password}
          </Title>
          <PasswordInput
            label={t.me.currentPassword}
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.currentTarget.value)}
          />
          <PasswordInput
            label={t.me.newPassword}
            autoComplete="new-password"
            required
            value={next}
            error={fields.password}
            onChange={(e) => setNext(e.currentTarget.value)}
          />
          {patch.isError && Object.keys(fields).length === 0 && (
            <Alert color="red" role="alert">
              {errorText(t, patch.error)}
            </Alert>
          )}
          <div>
            <Button type="submit" loading={patch.isPending}>
              {t.me.changePassword}
            </Button>
          </div>
        </Stack>
      </form>
    </Card>
  );
}

function Notifications({ user }: { user: User }) {
  const t = useT();
  const mail = useServerInfo().data?.mail ?? false;
  const patch = usePatchMe(user);
  return (
    <Card withBorder padding="md">
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t.me.notifications}
        </Title>
        <Select
          label={t.me.level}
          data={[
            { value: 'warning', label: t.me.levelWarning },
            { value: 'critical', label: t.me.levelCritical },
          ]}
          value={user.notifyLevel}
          allowDeselect={false}
          onChange={(v) => v && patch.mutate({ notifyLevel: v as 'warning' | 'critical' })}
        />
        <Switch
          size="md"
          label={t.me.emailOn}
          checked={user.notifyEmail}
          onChange={(e) => patch.mutate({ notifyEmail: e.currentTarget.checked })}
        />
        {!mail && (
          <Text size="sm" c="dimmed">
            {t.me.noMail}
          </Text>
        )}
        {patch.isError && (
          <Alert color="red" role="alert">
            {errorText(t, patch.error)}
          </Alert>
        )}
      </Stack>
    </Card>
  );
}

function TelegramLink() {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const [pending, setPending] = useState<{ code: string; url: string; expiresAt: number } | null>(
    null,
  );
  const status = useQuery({
    queryKey: ['telegram'],
    queryFn: () => ok(api.GET('/api/v1/me/telegram')),
    // while a link is waiting for the bot's Start, look for the binding
    refetchInterval: pending ? 3000 : false,
  });
  const link = useMutation({
    mutationFn: () => ok(api.POST('/api/v1/me/telegram/link')),
    onSuccess: setPending,
  });
  const unlink = useMutation({
    mutationFn: () => ok(api.DELETE('/api/v1/me/telegram')),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['telegram'] }),
  });
  const s = status.data;
  if (s?.linked && pending) setPending(null);
  return (
    <Card withBorder padding="md">
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t.me.telegram}
        </Title>
        {!s && <Loader size="sm" />}
        {s && !s.available && <Text c="dimmed">{t.me.telegramOff}</Text>}
        {s?.available && s.linked && (
          <>
            <Text data-testid="telegram-state">
              {fmt(t.me.telegramLinked, { time: formatTime(s.linkedAt ?? 0, locale) })}
            </Text>
            <div>
              <Button
                variant="light"
                color="red"
                loading={unlink.isPending}
                onClick={() => unlink.mutate()}
              >
                {t.me.unlink}
              </Button>
            </div>
          </>
        )}
        {s?.available && !s.linked && (
          <>
            <Text data-testid="telegram-state">{t.me.telegramNotLinked}</Text>
            {pending ? (
              <Stack gap="xs">
                <Anchor
                  href={pending.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tap"
                >
                  {t.me.openBot}
                </Anchor>
                <Code>{pending.code}</Code>
                <Text size="sm" c="dimmed">
                  {fmt(t.me.telegramHint, { time: formatTime(pending.expiresAt, locale) })}
                </Text>
              </Stack>
            ) : (
              <div>
                <Button loading={link.isPending} onClick={() => link.mutate()}>
                  {t.me.link}
                </Button>
              </div>
            )}
          </>
        )}
        {(link.isError || unlink.isError) && (
          <Alert color="red" role="alert">
            {errorText(t, link.error ?? unlink.error)}
          </Alert>
        )}
      </Stack>
    </Card>
  );
}

function Mutes() {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const mutes = useQuery({
    queryKey: ['mutes'],
    queryFn: () => ok(api.GET('/api/v1/me/mutes')),
  });
  const remove = useMutation({
    mutationFn: (id: number) =>
      ok(api.DELETE('/api/v1/me/mutes/{id}', { params: { path: { id } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['mutes'] }),
  });
  return (
    <Card withBorder padding="md">
      <Stack gap="sm">
        <Title order={2} size="h4">
          {t.me.mutes}
        </Title>
        <Text size="sm" c="dimmed">
          {t.me.mutesHint}
        </Text>
        {mutes.data?.items.length === 0 && <Text c="dimmed">{t.me.noMutes}</Text>}
        <Stack gap="xs" data-testid="mutes">
          {mutes.data?.items.map((m) => (
            <Group key={m.id} justify="space-between" wrap="nowrap" data-mute={m.hostName}>
              <div style={{ minWidth: 0 }}>
                <Text truncate>
                  {m.hostName}
                  {` · ${muteScope(m) ?? t.me.wholeHost}`}
                </Text>
                <Text size="xs" c="dimmed">
                  {m.until === null
                    ? t.me.untilCancel
                    : fmt(t.me.until, { time: formatTime(m.until, locale) })}
                </Text>
              </div>
              <Button
                variant="light"
                loading={remove.isPending && remove.variables === m.id}
                onClick={() => remove.mutate(m.id)}
              >
                {t.me.unmute}
              </Button>
            </Group>
          ))}
        </Stack>
      </Stack>
    </Card>
  );
}
