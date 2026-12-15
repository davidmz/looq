import {
  Alert,
  Button,
  Card,
  Group,
  Loader,
  Modal,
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
import { useNavigate, useParams } from 'react-router';
import { api, ifMatch, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { Host, HostDetail } from '../api/types.ts';
import { Conflict } from '../edit/Conflict.tsx';
import { useVersionedSave } from '../edit/useVersionedSave.ts';
import { fmt } from '../i18n/format.ts';
import { useT } from '../i18n/i18n.tsx';
import { Breadcrumbs } from '../ui/Breadcrumbs.tsx';
import { crumbs } from '../ui/crumbs.ts';
import { HostAccessPanel } from './HostAccess.tsx';
import { TokenCard, UpdateCommand } from './TokenCard.tsx';

type Draft = { name: string; groupId: string | null; ipOverride: string; mayBeOff: boolean };

/** Everything an administrator can change about one host. */
export function HostSettings() {
  const t = useT();
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const host = useQuery({
    queryKey: ['host', id],
    queryFn: () => ok(api.GET('/api/v1/hosts/{id}', { params: { path: { id } } })),
  });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => ok(api.GET('/api/v1/groups')) });

  const merge = (saved: Host) => {
    qc.setQueryData(['host', id], (old: HostDetail | undefined) =>
      old ? { ...old, ...saved } : old,
    );
    qc.invalidateQueries({ queryKey: ['hosts'] });
    qc.invalidateQueries({ queryKey: ['admin-hosts'] });
    qc.invalidateQueries({ queryKey: ['groups'] });
  };
  const [draft, setDraft] = useState<Draft | null>(null);
  const save = useVersionedSave<Host, Draft>(
    (value, version) =>
      ok(
        api.PATCH('/api/v1/hosts/{id}', {
          params: { path: { id }, header: ifMatch(version) },
          body: {
            name: value.name,
            groupId: value.groupId,
            ipOverride: value.ipOverride.trim() || null,
            mayBeOff: value.mayBeOff,
          },
        }),
      ),
    {
      onSaved: (saved) => {
        merge(saved);
        setDraft(null);
        notifications.show({ message: t.manage.saved });
      },
      onTakeTheirs: (current) => {
        merge(current);
        setDraft(null);
      },
    },
  );

  if (host.isError) {
    return (
      <Alert color="red" role="alert">
        {errorText(t, host.error)}
      </Alert>
    );
  }
  if (!host.data) return <Loader />;
  const h = host.data;
  const shown: Draft = draft ?? {
    name: h.name,
    groupId: h.group?.id ?? null,
    ipOverride: h.ipOverride ?? '',
    mayBeOff: h.mayBeOff,
  };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    save.run(shown, h.version);
  };
  const hidden = h.categories.flatMap((c) => c.graphs.filter((g) => g.hidden));
  return (
    <Stack gap="lg">
      <Breadcrumbs
        items={crumbs({ ...h, id }, { title: t.manage.settingsTitle, hostTo: `/hosts/${id}` })}
      />
      <Title order={1} size="h2">
        {t.manage.settingsTitle}
      </Title>

      <form onSubmit={submit}>
        <Stack gap="sm">
          <TextInput
            label={t.manage.hostName}
            required
            value={shown.name}
            onChange={(e) => setDraft({ ...shown, name: e.currentTarget.value })}
          />
          <Select
            label={t.manage.hostGroup}
            placeholder={t.manage.noGroupOption}
            clearable
            data={(groups.data?.items ?? []).map((g) => ({ value: g.id, label: g.name }))}
            value={shown.groupId}
            onChange={(v) => setDraft({ ...shown, groupId: v })}
          />
          <TextInput
            label={t.manage.hostIp}
            placeholder={h.detectedIp ?? t.manage.hostIpPlaceholder}
            description={
              h.detectedIp
                ? fmt(t.manage.hostIpDetected, { ip: h.detectedIp })
                : t.manage.hostIpNote
            }
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
            value={shown.ipOverride}
            onChange={(e) => setDraft({ ...shown, ipOverride: e.currentTarget.value })}
          />
          <Switch
            label={t.manage.mayBeOff}
            description={t.manage.mayBeOffNote}
            checked={shown.mayBeOff}
            onChange={(e) => setDraft({ ...shown, mayBeOff: e.currentTarget.checked })}
          />
          {save.conflict && <Conflict onKeepMine={save.keepMine} onTakeTheirs={save.takeTheirs} />}
          {save.error && (
            <Alert color="red" role="alert">
              {errorText(t, save.error)}
            </Alert>
          )}
          <div>
            <Button type="submit" loading={save.pending} disabled={draft === null}>
              {t.manage.save}
            </Button>
          </div>
        </Stack>
      </form>

      <Archive host={h} onChanged={merge} />
      <TokenSection host={h} onChanged={() => qc.invalidateQueries({ queryKey: ['host', id] })} />

      <section>
        <Title order={2} size="h4" mb="xs">
          {t.manage.hiddenGraphs}
        </Title>
        {hidden.length === 0 && <Text c="dimmed">{t.manage.noHidden}</Text>}
        <Stack gap="xs">
          {hidden.map((g) => (
            <HiddenGraph key={g.key} hostId={id} graphKey={g.key} title={g.title} />
          ))}
        </Stack>
      </section>

      <HostAccessPanel host={h} />
      <DeleteHost host={h} />
    </Stack>
  );
}

function Archive({ host, onChanged }: { host: HostDetail; onChanged: (h: Host) => void }) {
  const t = useT();
  const archived = host.archivedAt !== null;
  const toggle = useMutation({
    mutationFn: () =>
      ok(
        api.PATCH('/api/v1/hosts/{id}', {
          params: { path: { id: host.id }, header: ifMatch(host.version) },
          body: { archived: !archived },
        }),
      ),
    onSuccess: onChanged,
  });
  return (
    <Stack gap="xs">
      {archived && <Text c="dimmed">{t.manage.archivedNote}</Text>}
      <div>
        <Button variant="light" loading={toggle.isPending} onClick={() => toggle.mutate()}>
          {archived ? t.manage.unarchive : t.manage.archive}
        </Button>
      </div>
      {toggle.isError && (
        <Alert color="red" role="alert">
          {errorText(t, toggle.error)}
        </Alert>
      )}
    </Stack>
  );
}

function TokenSection({ host, onChanged }: { host: HostDetail; onChanged: () => void }) {
  const t = useT();
  const reissue = useMutation({
    mutationFn: () =>
      ok(api.POST('/api/v1/hosts/{id}/token', { params: { path: { id: host.id } } })),
    onSuccess: onChanged,
  });
  const revoke = useMutation({
    mutationFn: () =>
      ok(api.DELETE('/api/v1/hosts/{id}/token', { params: { path: { id: host.id } } })),
    onSuccess: onChanged,
  });
  return (
    <Card withBorder padding="sm">
      <Title order={2} size="h4" mb="xs">
        {t.manage.token}
      </Title>
      <Text size="sm" mb="xs" data-testid="token-state">
        {host.tokenActive ? t.manage.tokenActive : t.manage.tokenRevoked}
      </Text>
      <Group gap="xs">
        <Button variant="light" loading={reissue.isPending} onClick={() => reissue.mutate()}>
          {t.manage.reissue}
        </Button>
        {host.tokenActive && (
          <Button
            variant="light"
            color="red"
            loading={revoke.isPending}
            onClick={() => revoke.mutate()}
          >
            {t.manage.revoke}
          </Button>
        )}
      </Group>
      <Text size="xs" c="dimmed" mt={4}>
        {t.manage.reissueNote}
      </Text>
      <Stack mt="sm">
        <UpdateCommand />
      </Stack>
      {(reissue.isError || revoke.isError) && (
        <Alert color="red" mt="xs" role="alert">
          {errorText(t, reissue.error ?? revoke.error)}
        </Alert>
      )}
      <Modal
        opened={reissue.isSuccess}
        onClose={() => reissue.reset()}
        title={t.manage.reissue}
        size="lg"
      >
        {reissue.data && <TokenCard token={reissue.data.token} hostId={host.id} />}
        <Button mt="md" onClick={() => reissue.reset()}>
          {t.manage.done}
        </Button>
      </Modal>
    </Card>
  );
}

function HiddenGraph({
  hostId,
  graphKey,
  title,
}: {
  hostId: string;
  graphKey: string;
  title: string;
}) {
  const t = useT();
  const qc = useQueryClient();
  const show = useMutation({
    mutationFn: () =>
      ok(
        api.PATCH('/api/v1/hosts/{id}/graphs/{key}', {
          params: { path: { id: hostId, key: graphKey } },
          body: { hidden: false },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['host', hostId] }),
  });
  return (
    <Group justify="space-between" wrap="nowrap">
      <Text truncate>{title}</Text>
      <Button variant="light" loading={show.isPending} onClick={() => show.mutate()}>
        {t.manage.show}
      </Button>
    </Group>
  );
}

function DeleteHost({ host }: { host: HostDetail }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const del = useMutation({
    mutationFn: () =>
      ok(
        api.DELETE('/api/v1/hosts/{id}', {
          params: { path: { id: host.id } },
          body: { confirmName: confirm },
        }),
      ),
    onSuccess: () => {
      notifications.show({ message: t.manage.deleted });
      qc.removeQueries({ queryKey: ['host', host.id] });
      qc.invalidateQueries({ queryKey: ['hosts'] });
      qc.invalidateQueries({ queryKey: ['alerts'] });
      qc.invalidateQueries({ queryKey: ['admin-hosts'] });
      navigate('/admin/hosts', { replace: true });
    },
  });
  return (
    <section>
      <Button color="red" variant="outline" onClick={() => setOpen(true)}>
        {t.manage.deleteHost}
      </Button>
      <Modal opened={open} onClose={() => setOpen(false)} title={t.manage.deleteHost}>
        <Stack>
          <Text size="sm">{t.manage.deleteText}</Text>
          <TextInput
            label={t.manage.confirmName}
            placeholder={host.name}
            value={confirm}
            onChange={(e) => setConfirm(e.currentTarget.value)}
          />
          {del.isError && (
            <Alert color="red" role="alert">
              {errorText(t, del.error)}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" color="gray" onClick={() => setOpen(false)}>
              {t.manage.cancel}
            </Button>
            <Button
              color="red"
              disabled={confirm !== host.name}
              loading={del.isPending}
              onClick={() => del.mutate()}
            >
              {t.manage.delete}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </section>
  );
}
