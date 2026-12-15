import { Card, Group, Stack, Text } from '@mantine/core';
import type { FieldInfo } from '../api/types.ts';
import { formatCondition, formatValue } from '../charts/format.ts';
import { fieldColors, swatchStyle } from '../charts/series.ts';
import { fmt, formatTime } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { MuteMenu } from '../me/MuteMenu.tsx';
import { StatusBadge } from '../ui/StatusBadge.tsx';
import { ThresholdEditor } from './ThresholdEditor.tsx';

/** Per field: the last value, the state and the thresholds in force with their source. */
export function FieldTable({
  fields,
  base,
  stack,
  unit,
  hostId,
  graphKey,
  admin,
}: {
  fields: FieldInfo[];
  base: 1000 | 1024;
  stack: boolean;
  unit: string;
  hostId: string;
  graphKey: string;
  /** Set for administrators, who edit thresholds. */
  admin?: boolean;
}) {
  const t = useT();
  const { locale } = useLocale();
  const colors = fieldColors(fields.map((f) => f.key));
  return (
    <Stack gap="xs" data-testid="fields">
      {fields.map((f, i) => (
        <Card withBorder padding="sm" key={f.key} data-field={f.key}>
          <Group justify="space-between" wrap="nowrap" gap="sm">
            <Group gap={8} wrap="nowrap" style={{ minWidth: 0 }}>
              <span aria-hidden style={swatchStyle(f.key, colors[i] as string)} />
              <Text fw={600} truncate>
                {f.label}
              </Text>
            </Group>
            <StatusBadge status={f.state} quietOk />
          </Group>
          <Text size="sm" mt={4}>
            {t.graph.last}:{' '}
            <Text span fw={600}>
              {f.last ? formatValue(f.last.value, base, locale) : '–'}
            </Text>
            {f.last && (
              <Text span c="dimmed">
                {' · '}
                {formatTime(f.last.ts, locale)}
              </Text>
            )}
          </Text>
          <Text size="sm" c="dimmed">
            {fmt(t.graph.since, { time: formatTime(f.stateSince, locale) })}
          </Text>
          <div style={{ marginTop: 4 }}>
            <MuteMenu
              hostId={hostId}
              graph={graphKey}
              field={f.key}
              label={`${t.me.mute}: ${t.me.muteField.toLowerCase()}`}
            />
          </div>
          <Thresholds
            label={t.graph.warning}
            conditions={f.warning}
            source={f.warningSource}
            base={base}
          />
          <Thresholds
            label={t.graph.critical}
            conditions={f.critical}
            source={f.criticalSource}
            base={base}
          />
          {admin &&
            (['warning', 'critical'] as const).map((level) => (
              <ThresholdEditor
                key={level}
                hostId={hostId}
                graphKey={graphKey}
                field={f}
                level={level}
                base={base}
                fields={fields}
                stack={stack}
                unit={unit}
              />
            ))}
        </Card>
      ))}
    </Stack>
  );
}

function Thresholds({
  label,
  conditions,
  source,
  base,
}: {
  label: string;
  conditions: string[];
  source: 'plugin' | 'override';
  base: 1000 | 1024;
}) {
  const t = useT();
  const { locale } = useLocale();
  return (
    <Text size="sm" data-level={label}>
      {label}:{' '}
      {conditions.length === 0 ? (
        <Text span c="dimmed">
          {t.graph.noThresholds}
        </Text>
      ) : (
        <>
          <Text span fw={600}>
            {conditions.map((c) => formatCondition(c, base, locale)).join(', ')}
          </Text>
          <Text span c="dimmed">
            {' · '}
            {t.graph[source]}
          </Text>
        </>
      )}
    </Text>
  );
}
