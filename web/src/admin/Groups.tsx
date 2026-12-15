import {
  Alert,
  Button,
  Card,
  Loader,
  Modal,
  Group as Row,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { api, ifMatch, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { Group } from '../api/types.ts';
import { Conflict } from '../edit/Conflict.tsx';
import { useVersionedSave } from '../edit/useVersionedSave.ts';
import { fmt } from '../i18n/format.ts';
import { useT } from '../i18n/i18n.tsx';
import { grantable, moveGroup } from './model.ts';

/** Groups of hosts: create, rename, order, delete and who may see them. */
export function Groups() {
  const t = useT();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => ok(api.GET('/api/v1/groups')) });
  const create = useMutation({
    mutationFn: () => ok(api.POST('/api/v1/groups', { body: { name } })),
    onSuccess: () => {
      setName('');
      qc.invalidateQueries({ queryKey: ['groups'] });
    },
  });
  const move = useMutation({
    mutationFn: async ({ id, direction }: { id: string; direction: -1 | 1 }) => {
      for (const p of moveGroup(groups.data?.items ?? [], id, direction)) {
        await ok(
          api.PATCH('/api/v1/groups/{id}', {
            params: { path: { id: p.id }, header: ifMatch(p.version) },
            body: { position: p.position },
          }),
        );
      }
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['groups'] }),
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    create.mutate();
  };
  const items = groups.data?.items ?? [];
  const ordered = [...items].sort(
    (a, b) => a.position - b.position || a.name.localeCompare(b.name),
  );
  return (
    <Stack gap="md">
      <Title order={1} size="h2">
        {t.people.groupsTitle}
      </Title>
      <form onSubmit={submit}>
        <Row align="flex-end" gap="xs" wrap="nowrap">
          <TextInput
            style={{ flex: 1 }}
            label={t.people.newGroup}
            required
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <Button type="submit" loading={create.isPending}>
            {t.people.create}
          </Button>
        </Row>
      </form>
      {(create.isError || move.isError || groups.isError) && (
        <Alert color="red" role="alert">
          {errorText(t, create.error ?? move.error ?? groups.error)}
        </Alert>
      )}
      {groups.isPending && <Loader />}
      {groups.data && items.length === 0 && <Text c="dimmed">{t.people.noGroups}</Text>}
      <Stack gap="xs" data-testid="groups">
        {ordered.map((g, i) => (
          <GroupRow
            key={`${g.id}:${g.version}`}
            group={g}
            first={i === 0}
            last={i === ordered.length - 1}
            onMove={(direction) => move.mutate({ id: g.id, direction })}
          />
        ))}
      </Stack>
    </Stack>
  );
}

function GroupRow({
  group,
  first,
  last,
  onMove,
}: {
  group: Group;
  first: boolean;
  last: boolean;
  onMove: (direction: -1 | 1) => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [name, setName] = useState(group.name);
  const [access, setAccess] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['groups'] });
    qc.invalidateQueries({ queryKey: ['hosts'] });
  };
  const save = useVersionedSave<Group, string>(
    (value, version) =>
      ok(
        api.PATCH('/api/v1/groups/{id}', {
          params: { path: { id: group.id }, header: ifMatch(version) },
          body: { name: value },
        }),
      ),
    {
      onSaved: refresh,
      onTakeTheirs: (current) => {
        setName(current.name);
        refresh();
      },
    },
  );
  const del = useMutation({
    mutationFn: () => ok(api.DELETE('/api/v1/groups/{id}', { params: { path: { id: group.id } } })),
    onSuccess: () => {
      setConfirm(false);
      refresh();
    },
  });
  return (
    <Card withBorder padding="sm" data-group={group.name}>
      <Stack gap="xs">
        <Row gap="xs" wrap="nowrap" align="flex-end">
          <TextInput
            style={{ flex: 1 }}
            aria-label={t.people.groupName}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <Button
            disabled={name === group.name || name.trim() === ''}
            loading={save.pending}
            onClick={() => save.run(name, group.version)}
          >
            {t.people.rename}
          </Button>
        </Row>
        <Text size="sm" c="dimmed">
          {fmt(t.people.hostsCount, { n: group.hostCount })}
        </Text>
        {save.conflict && <Conflict onKeepMine={save.keepMine} onTakeTheirs={save.takeTheirs} />}
        {save.error && (
          <Alert color="red" role="alert">
            {errorText(t, save.error)}
          </Alert>
        )}
        <Row gap="xs">
          <Button variant="light" disabled={first} onClick={() => onMove(-1)}>
            ↑ {t.people.up}
          </Button>
          <Button variant="light" disabled={last} onClick={() => onMove(1)}>
            ↓ {t.people.down}
          </Button>
          <Button variant="light" onClick={() => setAccess(true)}>
            {t.people.groupAccess}
          </Button>
          <Button variant="light" color="red" onClick={() => setConfirm(true)}>
            {t.people.deleteGroup}
          </Button>
        </Row>
      </Stack>
      <GroupAccess group={group} opened={access} onClose={() => setAccess(false)} />
      <Modal opened={confirm} onClose={() => setConfirm(false)} title={t.people.deleteGroup}>
        <Stack>
          <Text size="sm">{t.people.deleteGroupText}</Text>
          {del.isError && (
            <Alert color="red" role="alert">
              {errorText(t, del.error)}
            </Alert>
          )}
          <Row justify="flex-end">
            <Button variant="subtle" color="gray" onClick={() => setConfirm(false)}>
              {t.people.cancel}
            </Button>
            <Button color="red" loading={del.isPending} onClick={() => del.mutate()}>
              {t.people.delete}
            </Button>
          </Row>
        </Stack>
      </Modal>
    </Card>
  );
}

function GroupAccess({
  group,
  opened,
  onClose,
}: {
  group: Group;
  opened: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [pick, setPick] = useState<string | null>(null);
  const key = ['group-access', group.id];
  const access = useQuery({
    queryKey: key,
    queryFn: () =>
      ok(api.GET('/api/v1/groups/{id}/access', { params: { path: { id: group.id } } })),
    enabled: opened,
  });
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => ok(api.GET('/api/v1/users')),
    enabled: opened,
  });
  const grant = useMutation({
    mutationFn: (userId: number) =>
      ok(
        api.PUT('/api/v1/groups/{id}/access/{userId}', {
          params: { path: { id: group.id, userId } },
        }),
      ),
    onSuccess: () => {
      setPick(null);
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ['host-access'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (userId: number) =>
      ok(
        api.DELETE('/api/v1/groups/{id}/access/{userId}', {
          params: { path: { id: group.id, userId } },
        }),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ['host-access'] });
    },
  });
  const granted = access.data?.items.map((a) => a.user.id) ?? [];
  const options = grantable(users.data?.items ?? [], granted).map((u) => ({
    value: String(u.id),
    label: `${u.name} (${u.email})`,
  }));
  return (
    <Modal opened={opened} onClose={onClose} title={`${t.people.groupAccess}: ${group.name}`}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t.people.groupAccessText}
        </Text>
        {access.isPending && <Loader size="sm" />}
        {access.data?.items.length === 0 && <Text c="dimmed">{t.people.noAccess}</Text>}
        <Stack gap="xs" data-testid="group-access">
          {access.data?.items.map((a) => (
            <Row key={a.user.id} justify="space-between" wrap="nowrap" data-user={a.user.email}>
              <div style={{ minWidth: 0 }}>
                <Text truncate>{a.user.name}</Text>
                <Text size="xs" c="dimmed" truncate>
                  {a.user.email}
                </Text>
              </div>
              <Button
                variant="light"
                color="red"
                loading={revoke.isPending && revoke.variables === a.user.id}
                onClick={() => revoke.mutate(a.user.id)}
              >
                {t.people.remove}
              </Button>
            </Row>
          ))}
        </Stack>
        <Row align="flex-end" gap="xs" wrap="nowrap">
          <Select
            style={{ flex: 1 }}
            label={t.people.addUser}
            placeholder={t.people.pickUser}
            data={options}
            value={pick}
            onChange={setPick}
            searchable
          />
          <Button disabled={pick === null} onClick={() => pick && grant.mutate(Number(pick))}>
            {t.people.add}
          </Button>
        </Row>
        {(grant.isError || revoke.isError) && (
          <Alert color="red" role="alert">
            {errorText(t, grant.error ?? revoke.error)}
          </Alert>
        )}
      </Stack>
    </Modal>
  );
}
