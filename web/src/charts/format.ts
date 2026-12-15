// Value and time formatting for charts (ARCHITECTURE §7).
import type { Locale } from '../i18n/i18n.tsx';

export type Base = 1000 | 1024;

const PREFIXES: Record<Base, string[]> = {
  1000: ['', 'k', 'M', 'G', 'T'],
  1024: ['', 'Ki', 'Mi', 'Gi', 'Ti'],
};

const formatters = new Map<Locale, Intl.NumberFormat>();
function numberFormat(locale: Locale) {
  let nf = formatters.get(locale);
  if (!nf) {
    nf = new Intl.NumberFormat(locale, { maximumSignificantDigits: 3, useGrouping: false });
    formatters.set(locale, nf);
  }
  return nf;
}

/**
 * A value with three significant digits and a prefix: k, M, G, T for base 1000 and Ki, Mi, Gi, Ti
 * for base 1024. Scaling goes only upward: below `base` there is no prefix, a small value stays
 * a plain fraction (0.42, not 420m).
 */
export function formatValue(v: number, base: Base, locale: Locale, step?: number): string {
  if (!Number.isFinite(v)) return '–';
  let nf = numberFormat(locale);
  const abs = Math.abs(v);
  let e = abs >= base ? Math.min(4, Math.floor(Math.log(abs) / Math.log(base))) : 0;
  let scaled = v / base ** e;
  // 999.6 rounds to 1000 and 1e6 / 1000^1 may land on 1000: move to the next prefix
  while (e < 4 && Math.abs(Number(nf.format(scaled).replace(',', '.'))) >= base) {
    e++;
    scaled = v / base ** e;
  }
  if (step !== undefined && step > 0) {
    // axis ticks: the precision follows the step, so neighbouring ticks never read the same
    const digits = Math.min(6, Math.max(0, Math.ceil(-Math.log10(step / base ** e) - 1e-9)));
    nf = new Intl.NumberFormat(locale, { maximumFractionDigits: digits, useGrouping: false });
  }
  return nf.format(scaled) + PREFIXES[base][e];
}

/** Y-axis labels for the ticks `splits`: one precision for all, set by the tick step. */
export function formatAxis(splits: number[], base: Base, locale: Locale): string[] {
  const step =
    splits.length > 1 ? Math.abs((splits[1] as number) - (splits[0] as number)) : undefined;
  return splits.map((v) => formatValue(v, base, locale, step));
}

const DAY = 86_400;

/** An x-axis tick: the time of day on short steps, the date on day steps, the month beyond. */
export function formatTick(sec: number, stepSec: number, locale: Locale): string {
  const opts: Intl.DateTimeFormatOptions =
    stepSec < DAY
      ? { hour: '2-digit', minute: '2-digit' }
      : stepSec < 28 * DAY
        ? { day: 'numeric', month: 'short' }
        : { month: 'short', year: '2-digit' };
  return new Intl.DateTimeFormat(locale, opts).format(sec * 1000);
}

/** The exact moment under the cursor. */
export function formatMoment(sec: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(sec * 1000);
}

/** Tick steps for a base-1024 axis: powers of two, so ticks land on 2Gi, 4Gi, 6Gi rather than 2.33Gi. */
export const binaryIncrs = (): number[] => Array.from({ length: 70 }, (_, i) => 2 ** (i - 10));

const CONDITION = /^(\s*(?:>=|<=|>|<)\s*)(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*$/i;

/**
 * A threshold condition such as `>1610612736` with its number written as on the chart (`>1.5Gi`).
 * Anything that is not an operator and a number is returned as it came.
 */
export function formatCondition(condition: string, base: Base, locale: Locale): string {
  const m = CONDITION.exec(condition);
  if (!m) return condition;
  return `${(m[1] as string).trim()}${formatValue(Number(m[2]), base, locale)}`;
}

/** A size in bytes: `12.3MiB`. */
export const formatBytes = (n: number, locale: Locale) => `${formatValue(n, 1024, locale)}B`;

/** Width of the vertical axis: the widest label plus uPlot's tick (10) and gap (5), at least 36. */
export const axisWidth = (labelWidths: number[]) =>
  Math.max(36, Math.ceil(Math.max(0, ...labelWidths)) + 17);
