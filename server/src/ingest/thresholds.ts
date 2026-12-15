// Threshold conditions (ARCHITECTURE §3.5): an operator, a number and an optional suffix,
// e.g. ">80", "<= 5", ">80%" or ">85Gi".

export type Op = '>' | '>=' | '<' | '<=';
/** '%' is a share of the maximum; the others are unit prefixes (ARCHITECTURE §3.5). */
export type Suffix = '' | '%' | 'k' | 'M' | 'G' | 'T' | 'Ki' | 'Mi' | 'Gi' | 'Ti';
export type Condition = { op: Op; value: number; suffix: Suffix };

const FACTOR: Record<Exclude<Suffix, '%'>, number> = {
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

/** Same bound as sample values (parse.ts MAX_VALUE): a threshold beyond it could never be met. */
const MAX_ABS = 1e300;

const CONDITION =
  /^\s*(>=|<=|>|<)\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(%|Ki|Mi|Gi|Ti|k|M|G|T)?\s*$/;

/** The one parser for plugin output and overrides; null if the text is not a condition. */
export function parseCondition(raw: string): Condition | null {
  const m = CONDITION.exec(raw);
  if (!m) return null;
  const value = Number(m[2]);
  const suffix = (m[3] ?? '') as Suffix;
  if (!Number.isFinite(value) || Math.abs(value) > MAX_ABS) return null;
  if (suffix !== '%' && Math.abs(value * FACTOR[suffix]) > MAX_ABS) return null;
  return { op: m[1] as Op, value, suffix };
}

/** The stored and displayed form: no spaces, shortest number, the suffix as written. */
export const formatCondition = (c: Condition) => `${c.op}${c.value}${c.suffix}`;

export const isPercent = (c: Condition) => c.suffix === '%';

/**
 * The number the value is compared with, or null when there is none: a condition in percent
 * needs a positive maximum.
 */
export function threshold(c: Condition, max: number | null): number | null {
  if (c.suffix === '%') return max !== null && max > 0 ? (max * c.value) / 100 : null;
  return c.value * FACTOR[c.suffix];
}

/** A condition without a threshold (percent of an unknown maximum) matches nothing. */
export function matches(c: Condition, v: number, max: number | null = null): boolean {
  const t = threshold(c, max);
  if (t === null) return false;
  switch (c.op) {
    case '>':
      return v > t;
    case '>=':
      return v >= t;
    case '<':
      return v < t;
    case '<=':
      return v <= t;
  }
}

export type Level = 'ok' | 'warning' | 'critical' | 'unknown';

/** Conditions of one level are OR-ed; critical wins over warning. null (U) is unknown. */
export function evaluate(
  value: number | null,
  warning: readonly Condition[],
  critical: readonly Condition[],
  max: number | null = null,
): Level {
  if (value === null) return 'unknown';
  if (critical.some((c) => matches(c, value, max))) return 'critical';
  if (warning.some((c) => matches(c, value, max))) return 'warning';
  return 'ok';
}
