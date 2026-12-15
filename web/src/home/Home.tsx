import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Card,
  Divider,
  Group,
  Loader,
  SimpleGrid,
  Stack,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type DragEvent, type KeyboardEvent, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { api, latestAgentVersion, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { Host } from '../api/types.ts';
import { useIsAdmin } from '../auth/me.tsx';
import { formatCondition, formatValue } from '../charts/format.ts';
import { fmt, formatCountry, formatFullTime, formatTime } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { activeMute } from '../me/mute.ts';
import { CheckIcon, GripIcon, SortIcon } from '../ui/icons.tsx';
import { OsIcon } from '../ui/OsIcon.tsx';
import { StatusBadge } from '../ui/StatusBadge.tsx';
import { STATUS_COLOR } from '../ui/theme.ts';
import { type Problem, problems, reorderIds, sections } from './model.ts';
import { sparkArea, sparkPath } from './spark.ts';

type HostSparks = NonNullable<Awaited<ReturnType<typeof fetchSparks>>>['items'][number];
const fetchSparks = () => ok(api.GET('/api/v1/hosts/sparks'));

/** The screens poll: there is no push channel (ARCHITECTURE §1). */
export const REFRESH_MS = 10_000;

const poll = { refetchInterval: REFRESH_MS, staleTime: REFRESH_MS / 2 } as const;

type HostsPage = { items: Host[]; total: number };

export function Home() {
  const t = useT();
  const qc = useQueryClient();
  const admin = useIsAdmin();
  const [reordering, setReordering] = useState(false);
  const [drag, setDrag] = useState<{ sectionId: string | null; hostId: string } | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const latestAgent = useQuery({
    queryKey: ['agent', 'latest'],
    queryFn: () => latestAgentVersion(),
    refetchInterval: 5 * 60_000,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const alerts = useQuery({
    queryKey: ['alerts'],
    queryFn: () => ok(api.GET('/api/v1/alerts')),
    ...poll,
  });
  const hosts = useQuery({
    queryKey: ['hosts'],
    queryFn: () => ok(api.GET('/api/v1/hosts')),
    staleTime: REFRESH_MS / 2,
    refetchInterval: reordering ? false : REFRESH_MS,
  });
  const saveOrder = useMutation({
    mutationFn: (ids: string[]) => ok(api.PUT('/api/v1/hosts/order', { body: { ids } })),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['hosts'] });
      const prev = qc.getQueryData<HostsPage>(['hosts']);
      if (prev) {
        const pos = new Map(ids.map((id, i) => [id, i]));
        qc.setQueryData<HostsPage>(['hosts'], {
          ...prev,
          items: prev.items.map((h) => {
            const nextPos = pos.get(h.id);
            return nextPos === undefined ? h : { ...h, position: nextPos };
          }),
        });
      }
      return { prev };
    },
    onError: (_err, _ids, ctx) => {
      if (ctx?.prev) qc.setQueryData(['hosts'], ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['hosts'] }),
  });
  // mini charts are extra: the list shows without them, and their failure is not an error
  const sparks = useQuery({
    queryKey: ['hosts', 'sparks'],
    queryFn: fetchSparks,
    ...poll,
  });
  const sparksOf = new Map((sparks.data?.items ?? []).map((s) => [s.host, s]));
  const groups = useQuery({
    queryKey: ['groups'],
    queryFn: () => ok(api.GET('/api/v1/groups')),
    ...poll,
  });
  // A link to a group (/#g<id>) lands on it once the list is there.
  const { hash } = useLocation();
  const ready = !!(alerts.data && hosts.data && groups.data);
  useEffect(() => {
    if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [ready, hash]);
  // hosts whose notifications the user turned off: marked in the list so that silence is explained
  const mutes = useQuery({ queryKey: ['mutes'], queryFn: () => ok(api.GET('/api/v1/me/mutes')) });
  const now = Math.floor(Date.now() / 1000);
  const mutedHosts = new Set(
    (mutes.data?.items ?? []).filter((m) => activeMute([m], m.host, now)).map((m) => m.host),
  );
  const failed = [alerts, hosts, groups].find((q) => q.isError);
  if (!alerts.data || !hosts.data || !groups.data) {
    return failed ? (
      <Alert color="red" role="alert">
        {errorText(t, failed.error)}
      </Alert>
    ) : (
      <Loader />
    );
  }
  const list = problems(alerts.data);
  const parts = sections(hosts.data.items, groups.data.items);
  const canReorder = admin && parts.some((s) => s.hosts.length > 1);
  const commitMove = (sectionHosts: Host[], fromId: string, toId: string) => {
    const next = reorderIds(
      sectionHosts.map((h) => h.id),
      fromId,
      toId,
    );
    if (next) saveOrder.mutate(next);
  };
  return (
    <Stack gap="xl">
      {failed && <Alert color="yellow">{t.home.refreshError}</Alert>}
      {saveOrder.isError && (
        <Alert color="red" role="alert">
          {errorText(t, saveOrder.error)}
        </Alert>
      )}
      {list.length > 0 && (
        <section aria-labelledby="problems">
          <Title order={2} size="h4" id="problems" mb="sm">
            {t.home.problems}
          </Title>
          <Stack gap="xs">
            {list.map((p) => (
              <ProblemRow
                key={`${p.hostId}/${p.kind === 'series' ? `${p.category}/${p.graphTitle}/${p.fieldLabel}` : ''}`}
                p={p}
              />
            ))}
          </Stack>
        </section>
      )}
      <section aria-labelledby="hosts">
        <Group justify="space-between" align="center" mb="sm" wrap="nowrap">
          <Title order={2} size="h4" id="hosts">
            {t.home.hosts}
          </Title>
          {canReorder && (
            <Tooltip label={reordering ? t.home.reorderDone : t.home.reorder}>
              <ActionIcon
                variant={reordering ? 'light' : 'subtle'}
                color={reordering ? 'looq' : 'gray'}
                aria-label={reordering ? t.home.reorderDone : t.home.reorder}
                aria-pressed={reordering}
                onClick={() => {
                  setReordering((v) => !v);
                  setDrag(null);
                  setOverId(null);
                }}
              >
                {reordering ? <CheckIcon /> : <SortIcon />}
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
        {reordering && (
          <Text size="xs" c="dimmed" mb="sm">
            {t.home.reorderHint}
          </Text>
        )}
        {parts.length === 0 && <Text c="dimmed">{t.home.noHosts}</Text>}
        <Stack gap="lg">
          {parts.map((s) => {
            const draggableSection = reordering && s.hosts.length > 1;
            return (
              <div key={s.id ?? 'none'} id={s.id ? `g${s.id}` : undefined}>
                {(s.name !== null || parts.length > 1) && (
                  <Group gap="xs" mb="xs" wrap="nowrap">
                    <Text
                      size="xs"
                      fw={600}
                      tt="uppercase"
                      c="dimmed"
                      style={{ letterSpacing: '0.06em', whiteSpace: 'nowrap' }}
                    >
                      {s.name ?? t.home.noGroup}
                    </Text>
                    <Badge
                      size="xs"
                      variant="default"
                      radius="xl"
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                      {s.hosts.length}
                    </Badge>
                    <Divider style={{ flex: 1 }} />
                  </Group>
                )}
                {/* wide screens: two columns, so a card does not stretch across the page */}
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs" verticalSpacing="xs">
                  {s.hosts.map((h, idx) => (
                    <HostRow
                      key={h.id}
                      host={h}
                      latestAgent={latestAgent.data}
                      muted={mutedHosts.has(h.id)}
                      sparks={sparksOf.get(h.id)}
                      reordering={reordering}
                      draggable={draggableSection}
                      dragging={drag?.hostId === h.id}
                      dropTarget={
                        drag?.sectionId === s.id && drag.hostId !== h.id && overId === h.id
                      }
                      onDragStart={() => setDrag({ sectionId: s.id, hostId: h.id })}
                      onDragOver={() => {
                        if (drag && drag.sectionId === s.id && overId !== h.id) setOverId(h.id);
                      }}
                      onDrop={() => {
                        if (drag && drag.sectionId === s.id) commitMove(s.hosts, drag.hostId, h.id);
                        setDrag(null);
                        setOverId(null);
                      }}
                      onDragEnd={() => {
                        setDrag(null);
                        setOverId(null);
                      }}
                      onMoveStep={(delta) => {
                        const target = s.hosts[idx + delta];
                        if (target) commitMove(s.hosts, h.id, target.id);
                      }}
                    />
                  ))}
                </SimpleGrid>
              </div>
            );
          })}
        </Stack>
      </section>
    </Stack>
  );
}

function ProblemRow({ p }: { p: Problem }) {
  const t = useT();
  const { locale } = useLocale();
  const status = p.kind === 'host' ? 'down' : p.state;
  const to = p.kind === 'host' ? `/hosts/${p.hostId}` : `/hosts/${p.hostId}?c=${p.category}`;
  return (
    <Card
      withBorder
      padding="sm"
      component={Link}
      to={to}
      className="tap"
      style={{ borderLeft: `4px solid var(--mantine-color-${STATUS_COLOR[status]}-filled)` }}
    >
      <Group justify="space-between" wrap="nowrap" w="100%" gap="sm">
        <div style={{ minWidth: 0 }}>
          <Text fw={600} truncate>
            {p.hostName}
          </Text>
          <Text size="sm" c="dimmed" truncate>
            {p.kind === 'host'
              ? t.home.hostDown
              : `${p.graphTitle} · ${p.fieldLabel}${p.value === null ? '' : ` = ${formatValue(p.value, p.base, locale)}`}${p.condition ? ` (${formatCondition(p.condition, p.base, locale)})` : ''}`}
            {' · '}
            {fmt(t.home.since, { time: formatTime(p.since, locale) })}
          </Text>
        </div>
        <StatusBadge status={status} />
      </Group>
    </Card>
  );
}

function HostRow({
  host,
  latestAgent,
  muted,
  sparks,
  reordering,
  draggable,
  dragging,
  dropTarget,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onMoveStep,
}: {
  host: Host;
  latestAgent: string | undefined;
  muted: boolean;
  sparks: HostSparks | undefined;
  reordering: boolean;
  draggable: boolean;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: () => void;
  onDragOver: () => void;
  onDrop: () => void;
  onDragEnd: () => void;
  onMoveStep: (delta: -1 | 1) => void;
}) {
  const t = useT();
  const { locale } = useLocale();
  const agentOutdated =
    host.agentVersion &&
    !host.agentVersion.endsWith('-sh') &&
    latestAgent &&
    host.agentVersion !== latestAgent
      ? fmt(t.home.agentOutdated, { installed: host.agentVersion, latest: latestAgent })
      : null;
  const status = host.status ?? 'unknown';
  const country = formatCountry(host.country, locale);
  const borderStyle =
    status === 'ok'
      ? {}
      : { borderLeft: `4px solid var(--mantine-color-${STATUS_COLOR[status]}-filled)` };
  const body = (
    <>
      <Group justify="space-between" align="flex-start" wrap="nowrap" w="100%" gap="sm">
        <div style={{ minWidth: 0, flex: 1 }}>
          <Group gap={6} wrap="nowrap">
            {draggable && (
              <GripIcon width={14} height={14} style={{ opacity: 0.45, flexShrink: 0 }} />
            )}
            <OsIcon os={host.os} title={host.osVersion} size={14} style={{ opacity: 0.6 }} />
            <Text fw={600} lh={1.3} truncate>
              {host.name}
            </Text>
          </Group>
          <Text size="xs" c="dimmed" mt={2} truncate>
            {host.ip && (
              <>
                <Text span size="xs" ff="monospace" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {host.ip}
                </Text>
                {' · '}
              </>
            )}
            {country && `${country} · `}
            {host.lastSeen === null ? (
              t.home.neverSeen
            ) : (
              <Tooltip label={formatFullTime(host.lastSeen, locale)} openDelay={200}>
                <time
                  dateTime={new Date(host.lastSeen * 1000).toISOString()}
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {fmt(t.home.lastSeen, { time: formatTime(host.lastSeen, locale) })}
                </time>
              </Tooltip>
            )}
            {muted ? ` · ${t.home.muted}` : null}
          </Text>
          {agentOutdated && (
            <Text size="xs" c="orange" truncate>
              {agentOutdated}
            </Text>
          )}
        </div>
        <StatusBadge status={host.status ?? 'unknown'} />
      </Group>
      {/* the percents sit in their own row under the name, at the right edge */}
      {sparks && (
        <Group justify="flex-end" w="100%" mt={6}>
          <Sparks s={sparks} />
        </Group>
      )}
    </>
  );
  if (reordering) {
    const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
      if (!draggable) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        onMoveStep(-1);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        onMoveStep(1);
      }
    };
    return (
      <Card
        withBorder
        padding="sm"
        className="tap"
        tabIndex={draggable ? 0 : undefined}
        draggable={draggable}
        onDragStart={(e: DragEvent<HTMLDivElement>) => {
          if (!draggable) return;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', host.id);
          onDragStart();
        }}
        onDragOver={(e: DragEvent<HTMLDivElement>) => {
          if (!draggable) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          onDragOver();
        }}
        onDrop={(e: DragEvent<HTMLDivElement>) => {
          if (!draggable) return;
          e.preventDefault();
          onDrop();
        }}
        onDragEnd={onDragEnd}
        onKeyDown={handleKeyDown}
        style={{
          ...borderStyle,
          cursor: draggable ? (dragging ? 'grabbing' : 'grab') : undefined,
          opacity: dragging ? 0.45 : 1,
          outline: dropTarget ? '2px dashed var(--mantine-color-looq-5)' : undefined,
          outlineOffset: dropTarget ? -2 : undefined,
          userSelect: draggable ? 'none' : undefined,
        }}
      >
        {body}
      </Card>
    );
  }
  return (
    <Card
      withBorder
      padding="sm"
      component={Link}
      to={`/hosts/${host.id}`}
      className="tap"
      style={borderStyle}
    >
      {body}
    </Card>
  );
}

const SPARK_W = 64;
const SPARK_H = 20;
const SPARK_WINDOW = 3600;

/** CPU, memory and the fullest disk over the last hour; the line only from sm up. */
function Sparks({ s }: { s: HostSparks }) {
  const t = useT();
  const to = Math.floor(Date.now() / 1000);
  const items = (['cpu', 'memory', 'disk'] as const).flatMap((k) => {
    const spark = s[k];
    return spark ? [{ k, ...spark }] : [];
  });
  if (items.length === 0) return null;
  return (
    <Group gap="sm" wrap="nowrap">
      {items.map(({ k, points, state }) => {
        const color =
          state === 'ok'
            ? 'var(--mantine-color-looq-5)'
            : `var(--mantine-color-${STATUS_COLOR[state]}-filled)`;
        const last = points.at(-1)?.[1] ?? 0;
        return (
          <div key={k} style={{ minWidth: SPARK_W }}>
            <Text
              size="xs"
              c="dimmed"
              lh={1.2}
              style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
            >
              {t.home.spark[k]}{' '}
              <Text span size="xs" fw={600} c={state === 'ok' ? undefined : color} lh={1.2}>
                {Math.round(last)}%
              </Text>
            </Text>
            <Box visibleFrom="sm">
              <svg width={SPARK_W} height={SPARK_H} aria-hidden="true" style={{ display: 'block' }}>
                {/* the track shows where 100 % is, so the fill reads as a level */}
                <rect
                  width={SPARK_W}
                  height={SPARK_H}
                  rx={2}
                  fill="var(--mantine-color-default-hover)"
                />
                <path
                  d={sparkArea(points, to - SPARK_WINDOW, to, SPARK_W, SPARK_H)}
                  fill={color}
                  fillOpacity={0.15}
                />
                <path
                  d={sparkPath(points, to - SPARK_WINDOW, to, SPARK_W, SPARK_H)}
                  fill="none"
                  stroke={color}
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                />
              </svg>
            </Box>
          </div>
        );
      })}
    </Group>
  );
}
