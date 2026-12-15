import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { api, ifMatch, ok } from '../api/client.ts';
import { errorText } from '../api/errors.ts';
import type { FieldInfo, GraphDetail } from '../api/types.ts';
import { formatCondition, formatValue } from '../charts/format.ts';
import { Conflict } from '../edit/Conflict.tsx';
import { useVersionedSave } from '../edit/useVersionedSave.ts';
import { fmt } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import {
  conditionsText,
  parseConditions,
  percentHelp,
  percentWithoutMax,
  sameConditions,
} from './conditions.ts';

type Level = 'warning' | 'critical';

/** An administrator's override of one level of one field, with the plugin's conditions beside it. */
export function ThresholdEditor({
  hostId,
  graphKey,
  field,
  level,
  base,
  fields,
  stack,
  unit,
}: {
  hostId: string;
  graphKey: string;
  field: FieldInfo;
  level: Level;
  base: 1000 | 1024;
  /** All fields of the graph: a max may be another one. */
  fields: FieldInfo[];
  stack: boolean;
  /** The graph's unit label (`bytes`), empty if it has none. */
  unit: string;
}) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const current = field[level];
  const plugin = level === 'warning' ? field.pluginWarning : field.pluginCritical;
  const source = level === 'warning' ? field.warningSource : field.criticalSource;
  const label = level === 'warning' ? t.graph.warning : t.graph.critical;
  const [draft, setDraft] = useState<string | null>(null);

  const apply = (saved: FieldInfo) => {
    qc.setQueryData(['graph', hostId, graphKey], (old: GraphDetail | undefined) =>
      old ? { ...old, fields: old.fields.map((f) => (f.key === saved.key ? saved : f)) } : old,
    );
    // states and alerts depend on thresholds
    qc.invalidateQueries({ queryKey: ['alerts'] });
    qc.invalidateQueries({ queryKey: ['host', hostId] });
    setDraft(null);
  };
  // null returns the level to the plugin's conditions
  const save = useVersionedSave<FieldInfo, string[] | null>(
    (value, version) =>
      ok(
        api.PATCH('/api/v1/hosts/{id}/graphs/{key}/fields/{field}', {
          params: {
            path: { id: hostId, key: graphKey, field: field.key },
            header: ifMatch(version),
          },
          body: { [level]: value },
        }),
      ),
    { onSaved: apply, onTakeTheirs: apply },
  );

  const text = draft ?? conditionsText(current);
  const dirty = draft !== null && !sameConditions(parseConditions(draft), current);
  const help = percentHelp(field, fields, stack);
  const noMax = percentWithoutMax(parseConditions(text), help);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (noMax) return;
    save.run(parseConditions(text), field.version);
  };
  return (
    <form onSubmit={submit} data-level={level}>
      <Stack gap={4} mt="xs">
        <TextInput
          label={`${label}: ${t.manage.thresholds.toLowerCase()}`}
          description={
            <>
              {t.manage.thresholdsHint}
              <br />
              {unit ? fmt(t.manage.unitsIn, { unit }) : t.manage.unitsPlain}
              <br />
              <span data-testid="percent-help">{percentText(t.manage, help, base, locale)}</span>
            </>
          }
          error={noMax ? t.manage.percentNone : undefined}
          placeholder={t.manage.none}
          value={text}
          onChange={(e) => setDraft(e.currentTarget.value)}
        />
        <Text size="xs" c="dimmed">
          {fmt(t.manage.pluginHas, {
            value:
              plugin.length === 0
                ? t.manage.none
                : plugin.map((c) => formatCondition(c, base, locale)).join(', '),
          })}
          {' · '}
          {t.graph[source]}
        </Text>
        {save.conflict && <Conflict onKeepMine={save.keepMine} onTakeTheirs={save.takeTheirs} />}
        {save.error && (
          <Alert color="red" role="alert">
            {errorText(t, save.error)}
          </Alert>
        )}
        <Group gap="xs">
          <Button type="submit" size="sm" disabled={!dirty || noMax} loading={save.pending}>
            {t.manage.save}
          </Button>
          <Button
            size="sm"
            variant="light"
            disabled={source === 'plugin'}
            onClick={() => save.run(null, field.version)}
          >
            {t.manage.backToPlugin}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function percentText(
  m: { percentField: string; percentStack: string; percentNumber: string; percentNone: string },
  help: ReturnType<typeof percentHelp>,
  base: 1000 | 1024,
  locale: Parameters<typeof formatValue>[2],
): string {
  switch (help.kind) {
    case 'field':
      return fmt(m.percentField, { name: help.label });
    case 'stack':
      return m.percentStack;
    case 'number':
      return fmt(m.percentNumber, { value: formatValue(help.value, base, locale) });
    case 'none':
      return m.percentNone;
  }
}
