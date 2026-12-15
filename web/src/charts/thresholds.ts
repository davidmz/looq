// Threshold conditions of a graph's fields as horizontal lines on the chart. The grammar is the
// Hub's (ARCHITECTURE §3.5): an operator, a number and an optional suffix, `%` of the field's max
// or a unit prefix.
export type Level = 'warning' | 'critical';
export type ThresholdLine = { value: number; level: Level };

const CONDITION =
  /^\s*(?:>=|<=|>|<)\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|Ki|Mi|Gi|Ti|k|M|G|T)?\s*$/i;

const FACTOR: Record<string, number> = {
  '': 1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
};

/** Whether the condition is a share of the field's max (`>80%`). */
export const isPercent = (condition: string) => /%\s*$/.test(condition);

/**
 * Where the condition lies on the axis: the number times its prefix, or a share of `max`. Null when
 * it does not parse, or is in % and there is no positive max.
 */
export function conditionValue(condition: string, max: number | null = null): number | null {
  const m = CONDITION.exec(condition);
  if (!m) return null;
  const n = Number(m[1]);
  const suffix = m[2] ?? '';
  if (suffix === '%') return max !== null && max > 0 ? (max * n) / 100 : null;
  // the prefixes are case-sensitive; the number's own `e` is not
  const factor = FACTOR[suffix];
  return factor === undefined ? null : n * factor;
}

/** What a field is a share of: the part of FieldInfo that decides it. */
export type MaxField = {
  key: string;
  max: string | null;
  last: { value: number } | null;
  warning: string[];
  critical: string[];
};

export type MaxKind =
  | { kind: 'number'; value: number }
  | { kind: 'field'; key: string }
  | { kind: 'stack' }
  | null;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** The plugin's max of a field (a number or another field), else the stack total, else none. */
export function maxKind(field: Pick<MaxField, 'max'>, stack: boolean): MaxKind {
  if (field.max !== null) {
    return NUMBER.test(field.max)
      ? { kind: 'number', value: Number(field.max) }
      : { kind: 'field', key: field.max };
  }
  return stack ? { kind: 'stack' } : null;
}

/** The max in the field's latest sample, or null when none is known. */
export function maxValue(field: MaxField, fields: MaxField[], stack: boolean): number | null {
  const k = maxKind(field, stack);
  if (k === null) return null;
  if (k.kind === 'number') return k.value;
  if (k.kind === 'field') return fields.find((f) => f.key === k.key)?.last?.value ?? null;
  return fields.reduce((sum, f) => sum + (f.last?.value ?? 0), 0);
}

/**
 * One line per distinct level and value across the graph's fields, drawn where the condition lies
 * now: a share of a max moves with the latest sample. When both levels share a value the critical
 * one wins, it is drawn on top of the warning.
 */
export function thresholdLines(fields: MaxField[], stack: boolean): ThresholdLine[] {
  const seen = new Map<string, ThresholdLine>();
  for (const level of ['warning', 'critical'] as const) {
    for (const f of fields) {
      const max = maxValue(f, fields, stack);
      for (const c of f[level]) {
        const value = conditionValue(c, max);
        if (value !== null) seen.set(String(value), { value, level });
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.value - b.value);
}
