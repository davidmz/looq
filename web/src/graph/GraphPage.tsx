import {
  Alert,
  Button,
  Card,
  Collapse,
  Group,
  Loader,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
  useComputedColorScheme,
} from '@mantine/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import { useIsAdmin } from '../auth/me.tsx';
import { PERIODS } from '../charts/periods.ts';
import {
  atNow,
  fromLocalInput,
  parseRange,
  type Range,
  rangeParams,
  shift,
  toLocalInput,
  zoomIn,
  zoomOut,
} from '../charts/range.ts';
import { UPlotChart } from '../charts/UPlotChart.tsx';
import { REFRESH_MS } from '../home/Home.tsx';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { Breadcrumbs } from '../ui/Breadcrumbs.tsx';
import { crumbs } from '../ui/crumbs.ts';
import { StatusBadge } from '../ui/StatusBadge.tsx';
import { FieldTable } from './FieldTable.tsx';
import { GraphAdmin } from './GraphAdmin.tsx';

const poll = { refetchInterval: REFRESH_MS, staleTime: REFRESH_MS / 2 } as const;
const nowSec = () => Math.floor(Date.now() / 1000);

/** One graph in detail: its own range, selection zoom, min/max, thresholds and field states. */
export function GraphPage() {
  const t = useT();
  const { locale } = useLocale();
  const dark = useComputedColorScheme('light') === 'dark';
  const { id = '', key = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { range, custom, period } = parseRange(params, nowSec());
  const admin = useIsAdmin();

  const host = useQuery({
    queryKey: ['host', id],
    queryFn: () => ok(api.GET('/api/v1/hosts/{id}', { params: { path: { id } } })),
    ...poll,
  });
  const info = useQuery({
    queryKey: ['graph', id, key],
    queryFn: () =>
      ok(api.GET('/api/v1/hosts/{id}/graphs/{key}', { params: { path: { id, key } } })),
    ...poll,
  });
  // a preset slides with the clock, a custom range stays where it is
  const data = useQuery({
    queryKey: ['graph-data', id, key, custom ? `${range.from}-${range.to}` : period],
    queryFn: async () => {
      const r = custom ? range : parseRange(new URLSearchParams({ p: period }), nowSec()).range;
      const body = await ok(
        api.GET('/api/v1/hosts/{id}/data', {
          params: { path: { id }, query: { graph: key, ...r } },
        }),
      );
      return { graph: body.graphs[0], range: r, now: nowSec() };
    },
    placeholderData: keepPreviousData,
    ...poll,
  });

  const setRange = (r: Range) => {
    const p = new URLSearchParams(params);
    const q = rangeParams(r);
    p.set('from', q.from);
    p.set('to', q.to);
    setParams(p, { replace: true });
  };
  const choosePeriod = (v: string) => {
    const p = new URLSearchParams(params);
    p.delete('from');
    p.delete('to');
    p.set('p', v);
    setParams(p, { replace: true });
  };

  if (info.isError) {
    return (
      <Alert color="red" role="alert">
        {errorText(t, info.error)}
      </Alert>
    );
  }
  if (!info.data) return <Loader />;
  const g = info.data;
  const hostTo = `/hosts/${id}?c=${g.category}${params.get('p') ? `&p=${params.get('p')}` : ''}`;
  const shown = data.data;
  const now = nowSec();
  return (
    <Stack gap="md">
      <Breadcrumbs
        items={crumbs(
          { id, name: host.data?.name ?? id, group: host.data?.group },
          { title: g.title, hostTo },
        )}
      />
      <Group justify="space-between" wrap="nowrap" gap="sm" align="flex-start">
        <div style={{ minWidth: 0 }}>
          <Title order={1} size="h2" style={{ overflowWrap: 'anywhere' }}>
            {g.title}
          </Title>
          {g.vlabel && (
            <Text size="sm" c="dimmed">
              {g.vlabel}
            </Text>
          )}
        </div>
        <StatusBadge status={g.status} quietOk />
      </Group>

      {admin && <GraphAdmin hostId={id} graph={g} />}
      <SegmentedControl
        fullWidth
        aria-label={t.graph.range}
        value={custom ? '' : period}
        onChange={choosePeriod}
        data={PERIODS.map((p) => ({ value: p, label: t.host[p] }))}
      />
      <RangeButtons
        range={range}
        custom={custom}
        now={now}
        onRange={setRange}
        onReset={() => choosePeriod(period)}
      />

      <Card withBorder padding="sm" data-testid="graph-card">
        {shown?.graph ? (
          <UPlotChart
            info={g}
            data={shown.graph}
            range={shown.range}
            now={shown.now}
            locale={locale}
            dark={dark}
            detail
            onZoom={setRange}
          />
        ) : (
          <Loader size="sm" />
        )}
        <Text size="xs" c="dimmed" mt="xs" visibleFrom="sm">
          {t.graph.selectHint}
        </Text>
      </Card>
      <Title order={2} size="h4">
        {t.graph.fields}
      </Title>
      <FieldTable
        fields={g.fields}
        base={g.base}
        stack={g.stack}
        unit={g.vlabel}
        hostId={id}
        graphKey={key}
        admin={admin}
      />
    </Stack>
  );
}

function RangeButtons({
  range,
  custom,
  now,
  onRange,
  onReset,
}: {
  range: Range;
  custom: boolean;
  now: number;
  onRange: (r: Range) => void;
  onReset: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(toLocalInput(range.from));
  const [to, setTo] = useState(toLocalInput(range.to));
  const a = fromLocalInput(from);
  const b = fromLocalInput(to);
  return (
    <Stack gap="xs">
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs" role="group" aria-label={t.graph.range}>
        <Button variant="light" onClick={() => onRange(shift(range, -1, now))}>
          ← {t.graph.earlier}
        </Button>
        <Button
          variant="light"
          disabled={atNow(range, now)}
          onClick={() => onRange(shift(range, 1, now))}
        >
          {t.graph.later} →
        </Button>
        <Button variant="light" onClick={() => onRange(zoomIn(range))}>
          + {t.graph.zoomIn}
        </Button>
        <Button variant="light" onClick={() => onRange(zoomOut(range, now))}>
          − {t.graph.zoomOut}
        </Button>
      </SimpleGrid>
      <Group gap="xs" grow>
        <Button
          variant="subtle"
          onClick={() => {
            setFrom(toLocalInput(range.from));
            setTo(toLocalInput(range.to));
            setOpen(!open);
          }}
        >
          {t.graph.custom}
        </Button>
        {custom && (
          <Button variant="subtle" color="gray" onClick={onReset}>
            {t.graph.reset}
          </Button>
        )}
      </Group>
      <Collapse expanded={open}>
        <Group gap="xs" align="flex-end" grow>
          <TextInput
            label={t.graph.from}
            type="datetime-local"
            value={from}
            onChange={(e) => setFrom(e.currentTarget.value)}
          />
          <TextInput
            label={t.graph.to}
            type="datetime-local"
            value={to}
            onChange={(e) => setTo(e.currentTarget.value)}
          />
          <Button
            disabled={a === null || b === null || b <= a}
            onClick={() => a !== null && b !== null && onRange({ from: a, to: b })}
          >
            {t.graph.apply}
          </Button>
        </Group>
      </Collapse>
    </Stack>
  );
}
