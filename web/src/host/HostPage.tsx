import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Card,
  CopyButton,
  Group,
  Loader,
  SegmentedControl,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
  useComputedColorScheme,
} from '@mantine/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { Category, GraphData, GraphInfo, HostDetail } from '../api/types.ts';
import { useIsAdmin } from '../auth/me.tsx';
import { PERIODS, parsePeriod, periodRange } from '../charts/periods.ts';
import { UPlotChart } from '../charts/UPlotChart.tsx';
import { REFRESH_MS } from '../home/Home.tsx';
import { fmt, formatCountry, formatTime } from '../i18n/format.ts';
import { type Locale, useLocale, useT } from '../i18n/i18n.tsx';
import { MuteMenu, MuteStatus } from '../me/MuteMenu.tsx';
import { Breadcrumbs } from '../ui/Breadcrumbs.tsx';
import { crumbs } from '../ui/crumbs.ts';
import { CheckIcon, CopyIcon, GearIcon } from '../ui/icons.tsx';
import { OsIcon } from '../ui/OsIcon.tsx';
import { StatusBadge } from '../ui/StatusBadge.tsx';
import { STATUS_COLOR, type Status } from '../ui/theme.ts';
import { sortCategories } from './categories.ts';
import { EventFeed } from './EventFeed.tsx';
import { ReportCard } from './ReportCard.tsx';

type ScreenData = { graphs: GraphData[]; range: { from: number; to: number }; now: number };

const poll = { refetchInterval: REFRESH_MS, staleTime: REFRESH_MS / 2 } as const;

export function HostPage() {
  const t = useT();
  const { locale } = useLocale();
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const period = parsePeriod(params.get('p'));
  const admin = useIsAdmin();

  const host = useQuery({
    queryKey: ['host', id],
    queryFn: () => ok(api.GET('/api/v1/hosts/{id}', { params: { path: { id } } })),
    ...poll,
  });
  const categories = sortCategories(host.data?.categories ?? []);
  const wanted = params.get('c');
  const category = categories.find((c) => c.key === wanted) ?? categories[0];
  const graphs = category?.graphs.filter((g) => !g.hidden) ?? [];

  // one request returns every graph of the screen; the window slides with each poll
  const data = useQuery({
    queryKey: ['host-data', id, category?.key, period],
    queryFn: async () => {
      const now = Math.floor(Date.now() / 1000);
      const range = periodRange(period, now);
      const body = await ok(
        api.GET('/api/v1/hosts/{id}/data', {
          params: { path: { id }, query: { category: category?.key, ...range } },
        }),
      );
      return { graphs: body.graphs, range, now };
    },
    enabled: graphs.length > 0,
    placeholderData: keepPreviousData,
    ...poll,
  });

  if (host.isError) {
    return (
      <Alert color="red" role="alert">
        {errorText(t, host.error)}
      </Alert>
    );
  }
  if (!host.data) return <Loader />;
  const h = host.data;
  const select = (next: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) p.set(k, v);
    setParams(p, { replace: true });
  };
  return (
    <Stack gap="md">
      <Breadcrumbs items={crumbs({ ...h, id })} />
      <Header
        host={h}
        actions={
          <Group gap={4} wrap="nowrap">
            <MuteMenu hostId={id} compact />
            {admin && (
              <Tooltip label={t.manage.settings}>
                <ActionIcon
                  component={Link}
                  to={`/hosts/${id}/settings`}
                  variant="subtle"
                  color="gray"
                  size="lg"
                  aria-label={t.manage.settings}
                >
                  <GearIcon />
                </ActionIcon>
              </Tooltip>
            )}
          </Group>
        }
      />
      <MuteStatus hostId={id} />
      {h.ingestWarnings && h.ingestWarnings.items.length > 0 && (
        <Alert color="yellow" title={t.host.warnings}>
          {h.ingestWarnings.items.slice(0, 5).map((w) => (
            <Text size="sm" key={`${w.line}:${w.message}`}>
              {w.line}: {w.message}
            </Text>
          ))}
        </Alert>
      )}
      {categories.length === 0 ? (
        <Text c="dimmed">{t.host.noGraphs}</Text>
      ) : (
        <>
          <Group gap="xs" role="group" aria-label={t.host.categories}>
            {categories.map((c) => (
              <CategoryButton
                key={c.key}
                category={c}
                active={c.key === category?.key}
                onSelect={() => select({ c: c.key })}
              />
            ))}
          </Group>
          {graphs.length > 0 && (
            <SegmentedControl
              fullWidth
              aria-label={t.host.period}
              value={period}
              onChange={(p) => select({ p })}
              data={PERIODS.map((p) => ({ value: p, label: t.host[p] }))}
            />
          )}
          <Stack gap="md" opacity={data.isPlaceholderData ? 0.5 : 1}>
            {graphs.map((g) => (
              <GraphCard
                key={g.key}
                hostId={id}
                period={period}
                info={g}
                data={data.data}
                locale={locale}
              />
            ))}
          </Stack>
          {category?.reports.map((report) => (
            <ReportCard key={JSON.stringify([report.plugin, report.key])} report={report} />
          ))}
        </>
      )}
      <EventFeed
        hostId={id}
        bases={Object.fromEntries(categories.flatMap((c) => c.graphs.map((g) => [g.key, g.base])))}
      />
    </Stack>
  );
}

function Header({ host, actions }: { host: HostDetail; actions: ReactNode }) {
  const t = useT();
  const { locale } = useLocale();
  const status: Status = host.status ?? 'unknown';
  const meta = [
    formatCountry(host.country, locale),
    host.osVersion || host.os,
    host.agentVersion ? `${t.host.agent} ${host.agentVersion}` : null,
    host.lastSeen === null
      ? t.home.neverSeen
      : fmt(t.home.lastSeen, { time: formatTime(host.lastSeen, locale) }),
  ].filter(Boolean);
  return (
    <div>
      {/* on a narrow screen the status and the icons move below the name as one piece */}
      <Group gap="xs" wrap="wrap" align="center">
        <Group gap="sm" wrap="nowrap" align="center" style={{ minWidth: 0, maxWidth: '100%' }}>
          <OsIcon os={host.os} title={host.osVersion} size={22} style={{ opacity: 0.6 }} />
          <Title order={1} size="h2" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {host.name}
          </Title>
        </Group>
        <Group gap={4} wrap="nowrap" align="center">
          <StatusBadge status={status} />
          {actions}
        </Group>
      </Group>
      <Group gap={6} wrap="wrap" align="center">
        {host.ip && (
          <CopyButton value={host.ip}>
            {({ copied, copy }) => (
              <Tooltip label={copied ? t.host.ipCopied : t.host.copyIp}>
                <UnstyledButton
                  type="button"
                  onClick={copy}
                  aria-label={`${t.host.copyIp}: ${host.ip}`}
                  data-testid="host-ip"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontFamily: 'var(--mantine-font-family-monospace)',
                    fontSize: 'var(--mantine-font-size-sm)',
                    color: copied
                      ? 'var(--mantine-color-green-text)'
                      : 'var(--mantine-color-dimmed)',
                  }}
                >
                  <span>{host.ip}</span>
                  {copied ? (
                    <CheckIcon width={13} height={13} />
                  ) : (
                    <CopyIcon width={13} height={13} />
                  )}
                </UnstyledButton>
              </Tooltip>
            )}
          </CopyButton>
        )}
        {host.ip && meta.length > 0 && (
          <Text span size="sm" c="dimmed" aria-hidden="true">
            ·
          </Text>
        )}
        <Text size="sm" c="dimmed">
          {meta.join(' · ')}
        </Text>
      </Group>
    </div>
  );
}

function CategoryButton({
  category,
  active,
  onSelect,
}: {
  category: Category;
  active: boolean;
  onSelect: () => void;
}) {
  const t = useT();
  return (
    <Button
      variant={active ? 'filled' : 'light'}
      color={active ? 'looq' : 'gray'}
      aria-pressed={active}
      aria-label={`${category.key}, ${t.status[category.status]}`}
      onClick={onSelect}
      leftSection={
        <span
          aria-hidden
          style={{
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: `var(--mantine-color-${STATUS_COLOR[category.status]}-filled)`,
            boxShadow: '0 0 0 2px var(--mantine-color-body)',
          }}
        />
      }
    >
      {category.key}
    </Button>
  );
}

function GraphCard({
  hostId,
  period,
  info,
  data,
  locale,
}: {
  hostId: string;
  period: string;
  info: GraphInfo;
  data: ScreenData | undefined;
  locale: Locale;
}) {
  const dark = useComputedColorScheme('light') === 'dark';
  const graph = data?.graphs.find((g) => g.key === info.key);
  return (
    <Card withBorder padding="sm" data-testid="graph-card" data-graph={info.key}>
      <Group justify="space-between" wrap="nowrap" mb="xs" gap="sm">
        <div style={{ minWidth: 0 }}>
          <Anchor
            component={Link}
            to={`/hosts/${hostId}/graphs/${info.key}?p=${period}`}
            c="inherit"
            underline="hover"
            className="tap"
          >
            <Title order={2} size="h5">
              {info.title}
            </Title>
          </Anchor>
          {info.vlabel && (
            <Text size="xs" c="dimmed">
              {info.vlabel}
            </Text>
          )}
        </div>
        <StatusBadge status={info.status} quietOk />
      </Group>
      {graph && data ? (
        <UPlotChart
          info={info}
          data={graph}
          range={data.range}
          now={data.now}
          locale={locale}
          dark={dark}
        />
      ) : (
        <Loader size="sm" />
      )}
    </Card>
  );
}
