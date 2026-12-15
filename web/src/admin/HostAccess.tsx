import {
  Alert,
  Button,
  Card,
  Checkbox,
  Group,
  Loader,
  Select,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { HostAccess, HostDetail } from '../api/types.ts';
import { useT } from '../i18n/i18n.tsx';
import { categoriesToSend, grantable, isWhole, toggle, WHOLE } from './model.ts';

/**
 * Who sees the host: grants on the host (whole or by category) and the ones that come through a
 * group, which can only be changed on the group.
 */
export function HostAccessPanel({ host }: { host: HostDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const key = ['host-access', host.id];
  const access = useQuery({
    queryKey: key,
    queryFn: () => ok(api.GET('/api/v1/hosts/{id}/access', { params: { path: { id: host.id } } })),
  });
  const users = useQuery({ queryKey: ['users'], queryFn: () => ok(api.GET('/api/v1/users')) });
  const categories = host.categories.map((c) => c.key);
  const put = useMutation({
    mutationFn: ({ userId, list }: { userId: number; list: string[] }) =>
      ok(
        api.PUT('/api/v1/hosts/{id}/access/{userId}', {
          params: { path: { id: host.id, userId } },
          body: { categories: list },
        }),
      ),
    onSuccess: (list) => qc.setQueryData(key, list),
  });
  const remove = useMutation({
    mutationFn: (userId: number) =>
      ok(
        api.DELETE('/api/v1/hosts/{id}/access/{userId}', {
          params: { path: { id: host.id, userId } },
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const [pick, setPick] = useState<string | null>(null);
  const items = access.data?.items ?? [];
  const options = grantable(
    users.data?.items ?? [],
    items.map((a) => a.user.id),
  ).map((u) => ({ value: String(u.id), label: `${u.name} (${u.email})` }));
  return (
    <section data-testid="host-access">
      <Title order={2} size="h4" mb="xs">
        {t.people.hostAccess}
      </Title>
      <Text size="sm" c="dimmed" mb="xs">
        {t.people.adminsSeeAll}
      </Text>
      {access.isPending && <Loader size="sm" />}
      {access.data && items.length === 0 && <Text c="dimmed">{t.people.noAccess}</Text>}
      <Stack gap="xs">
        {items.map((a) => (
          <AccessRow
            key={`${a.user.id}:${a.via}`}
            item={a}
            categories={categories}
            saving={put.isPending && put.variables?.userId === a.user.id}
            onSave={(list) => put.mutate({ userId: a.user.id, list })}
            onRemove={() => remove.mutate(a.user.id)}
          />
        ))}
      </Stack>
      <Group align="flex-end" gap="xs" wrap="nowrap" mt="sm">
        <Select
          style={{ flex: 1 }}
          label={t.people.addUser}
          placeholder={t.people.pickUser}
          data={options}
          value={pick}
          onChange={setPick}
          searchable
        />
        <Button
          disabled={pick === null}
          loading={put.isPending && put.variables?.userId === Number(pick)}
          onClick={() => {
            if (!pick) return;
            put.mutate({ userId: Number(pick), list: [WHOLE] }, { onSuccess: () => setPick(null) });
          }}
        >
          {t.people.add}
        </Button>
      </Group>
      {(put.isError || remove.isError) && (
        <Alert color="red" mt="xs" role="alert">
          {errorText(t, put.error ?? remove.error)}
        </Alert>
      )}
    </section>
  );
}

function AccessRow({
  item,
  categories,
  saving,
  onSave,
  onRemove,
}: {
  item: HostAccess;
  categories: string[];
  saving: boolean;
  onSave: (list: string[]) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [whole, setWhole] = useState(isWhole(item.categories));
  const [selected, setSelected] = useState(item.categories.filter((c) => c !== WHOLE));
  const viaGroup = item.via === 'group';
  return (
    <Card withBorder padding="sm" data-user={item.user.email} data-via={item.via}>
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
        <div style={{ minWidth: 0 }}>
          <Text fw={600} truncate>
            {item.user.name}
          </Text>
          <Text size="xs" c="dimmed" truncate>
            {item.user.email}
          </Text>
          <Text size="sm" mt={4}>
            {viaGroup
              ? t.people.viaGroup
              : isWhole(item.categories)
                ? t.people.wholeHost
                : `${t.people.categories}: ${item.categories.join(', ')}`}
          </Text>
        </div>
        {!viaGroup && (
          <Group gap="xs">
            <Button variant="light" onClick={() => setEditing(!editing)}>
              {t.people.edit}
            </Button>
            <Button variant="light" color="red" onClick={onRemove}>
              {t.people.remove}
            </Button>
          </Group>
        )}
      </Group>
      {editing && !viaGroup && (
        <Stack gap="xs" mt="sm">
          <Checkbox
            size="md"
            label={t.people.wholeHost}
            checked={whole}
            onChange={(e) => setWhole(e.currentTarget.checked)}
          />
          {!whole && (
            <Stack gap={6}>
              {categories.map((c) => (
                <Checkbox
                  key={c}
                  size="md"
                  label={c}
                  checked={selected.includes(c)}
                  onChange={() => setSelected(toggle(selected, c))}
                />
              ))}
            </Stack>
          )}
          <div>
            <Button
              loading={saving}
              disabled={!whole && selected.length === 0}
              onClick={() => {
                onSave(categoriesToSend(whole, selected));
                setEditing(false);
              }}
            >
              {t.people.save}
            </Button>
          </div>
        </Stack>
      )}
    </Card>
  );
}
