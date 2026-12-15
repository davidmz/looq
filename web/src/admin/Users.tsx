import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  CopyButton,
  Group,
  Loader,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { api, ifMatch, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import { useServerInfo } from '../api/server-info.tsx';
import type { User } from '../api/types.ts';
import { useMe } from '../auth/me.tsx';
import { fmt, formatTime } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';

/** Users with their roles, and the invitations. */
export function Users() {
  const t = useT();
  const users = useQuery({ queryKey: ['users'], queryFn: () => ok(api.GET('/api/v1/users')) });
  return (
    <Stack gap="lg">
      <Title order={1} size="h2">
        {t.people.usersTitle}
      </Title>
      {users.isError && (
        <Alert color="red" role="alert">
          {errorText(t, users.error)}
        </Alert>
      )}
      {users.isPending && <Loader />}
      <Stack gap="xs" data-testid="users">
        {users.data?.items.map((u) => (
          <UserRow key={u.id} user={u} />
        ))}
      </Stack>
      <Invites />
    </Stack>
  );
}

function UserRow({ user }: { user: User }) {
  const t = useT();
  const me = useMe().data;
  const qc = useQueryClient();
  const patch = useMutation({
    mutationFn: (body: { role?: 'admin' | 'user'; disabled?: boolean }) =>
      ok(
        api.PATCH('/api/v1/users/{id}', {
          params: { path: { id: user.id }, header: ifMatch(user.version) },
          body,
        }),
      ),
    // success or a stale version: either way show what the server has now
    onSettled: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
  const self = me?.id === user.id;
  const disabled = user.disabledAt !== null;
  return (
    <Card withBorder padding="sm" data-user={user.email}>
      <Group justify="space-between" wrap="nowrap" gap="sm" align="flex-start">
        <div style={{ minWidth: 0 }}>
          <Group gap={6}>
            <Text fw={600} truncate>
              {user.name}
            </Text>
            {self && (
              <Badge variant="light" color="gray">
                {t.people.you}
              </Badge>
            )}
            {disabled && <Badge color="gray">{t.people.disabled}</Badge>}
          </Group>
          <Text size="sm" c="dimmed" truncate>
            {user.email}
          </Text>
        </div>
      </Group>
      <Group mt="xs" gap="md" align="flex-end">
        <Select
          aria-label={t.people.role}
          data={[
            { value: 'user', label: t.people.user },
            { value: 'admin', label: t.people.admin },
          ]}
          value={user.role}
          allowDeselect={false}
          onChange={(role) => role && patch.mutate({ role: role as 'admin' | 'user' })}
          w={200}
        />
        <Switch
          size="md"
          label={t.people.disabled}
          checked={disabled}
          onChange={(e) => patch.mutate({ disabled: e.currentTarget.checked })}
        />
      </Group>
      {patch.isError && (
        <Alert color="red" mt="xs" role="alert">
          {errorText(t, patch.error)}
        </Alert>
      )}
    </Card>
  );
}

function Invites() {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const mail = useServerInfo().data?.mail ?? false;
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'user'>('user');
  const invites = useQuery({
    queryKey: ['invites'],
    queryFn: () => ok(api.GET('/api/v1/invites')),
  });
  const create = useMutation({
    mutationFn: () => ok(api.POST('/api/v1/invites', { body: { email, role } })),
    onSuccess: () => {
      setEmail('');
      qc.invalidateQueries({ queryKey: ['invites'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) =>
      ok(api.DELETE('/api/v1/invites/{id}', { params: { path: { id } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['invites'] }),
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <section>
      <Title order={2} size="h4" mb="xs">
        {t.people.invitesTitle}
      </Title>
      <form onSubmit={submit}>
        <Stack gap="sm">
          <TextInput
            label={t.people.inviteEmail}
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.currentTarget.value)}
          />
          <Select
            label={t.people.role}
            data={[
              { value: 'user', label: t.people.user },
              { value: 'admin', label: t.people.admin },
            ]}
            value={role}
            allowDeselect={false}
            onChange={(v) => v && setRole(v as 'admin' | 'user')}
          />
          {create.isError && (
            <Alert color="red" role="alert">
              {errorText(t, create.error)}
            </Alert>
          )}
          <div>
            <Button type="submit" loading={create.isPending}>
              {t.people.invite}
            </Button>
          </div>
        </Stack>
      </form>
      {create.data && (
        <Alert color="green" mt="sm" data-testid="invite-result">
          {mail ? (
            fmt(t.people.inviteSentMail, { email: create.data.email })
          ) : (
            <Stack gap="xs">
              <Text size="sm">{t.people.inviteLinkNoMail}</Text>
              <Group gap="xs" wrap="nowrap" align="flex-start">
                <Code data-testid="invite-link" style={{ overflowWrap: 'anywhere', flex: 1 }}>
                  {create.data.link}
                </Code>
                <CopyButton value={create.data.link}>
                  {({ copied, copy }) => (
                    <Button variant="light" size="sm" onClick={copy}>
                      {copied ? t.people.copied : t.people.copy}
                    </Button>
                  )}
                </CopyButton>
              </Group>
            </Stack>
          )}
        </Alert>
      )}
      <Title order={3} size="h5" mt="md" mb="xs">
        {t.people.pendingInvites}
      </Title>
      {invites.data?.items.length === 0 && <Text c="dimmed">{t.people.noInvites}</Text>}
      <Stack gap="xs" data-testid="invites">
        {invites.data?.items.map((i) => (
          <Group key={i.id} justify="space-between" wrap="nowrap" data-invite={i.email ?? ''}>
            <div style={{ minWidth: 0 }}>
              <Text truncate>{i.email ?? t.people.firstAdminInvite}</Text>
              <Text size="xs" c="dimmed">
                {i.role === 'admin' ? t.people.admin : t.people.user} ·{' '}
                {fmt(t.people.expires, { time: formatTime(i.expiresAt, locale) })}
              </Text>
            </div>
            <Button
              variant="light"
              color="red"
              loading={remove.isPending && remove.variables === i.id}
              onClick={() => remove.mutate(i.id)}
            >
              {t.people.revoke}
            </Button>
          </Group>
        ))}
      </Stack>
    </section>
  );
}
