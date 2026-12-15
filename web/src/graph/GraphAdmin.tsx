import { Alert, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { GraphDetail } from '../api/types.ts';
import { useT } from '../i18n/i18n.tsx';

/** Hide or show a graph, or forget it until the next packet that carries it. */
export function GraphAdmin({ hostId, graph }: { hostId: string; graph: GraphDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState(false);
  const params = { path: { id: hostId, key: graph.key } };
  const toggle = useMutation({
    mutationFn: () =>
      ok(api.PATCH('/api/v1/hosts/{id}/graphs/{key}', { params, body: { hidden: !graph.hidden } })),
    onSuccess: (saved) => {
      qc.setQueryData(['graph', hostId, graph.key], saved);
      qc.invalidateQueries({ queryKey: ['host', hostId] });
      qc.invalidateQueries({ queryKey: ['alerts'] });
    },
  });
  const forget = useMutation({
    mutationFn: () => ok(api.POST('/api/v1/hosts/{id}/graphs/{key}/forget', { params })),
    onSuccess: () => {
      notifications.show({ message: t.manage.forget });
      qc.invalidateQueries({ queryKey: ['host', hostId] });
      qc.invalidateQueries({ queryKey: ['alerts'] });
      navigate(`/hosts/${hostId}?c=${graph.category}`, { replace: true });
    },
  });
  return (
    <Stack gap="xs" data-testid="graph-admin">
      {graph.hidden && <Alert color="gray">{t.manage.hiddenNote}</Alert>}
      <Group gap="xs">
        <Button variant="light" loading={toggle.isPending} onClick={() => toggle.mutate()}>
          {graph.hidden ? t.manage.unhideGraph : t.manage.hideGraph}
        </Button>
        <Button variant="light" color="gray" onClick={() => setConfirm(true)}>
          {t.manage.forget}
        </Button>
      </Group>
      {toggle.isError && (
        <Alert color="red" role="alert">
          {errorText(t, toggle.error)}
        </Alert>
      )}
      <Modal opened={confirm} onClose={() => setConfirm(false)} title={t.manage.forget}>
        <Stack>
          <Text size="sm">{t.manage.forgetText}</Text>
          {forget.isError && (
            <Alert color="red" role="alert">
              {errorText(t, forget.error)}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="subtle" color="gray" onClick={() => setConfirm(false)}>
              {t.manage.cancel}
            </Button>
            <Button loading={forget.isPending} onClick={() => forget.mutate()}>
              {t.manage.forgetConfirm}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
