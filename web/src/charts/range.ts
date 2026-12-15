// The time window of a graph: a preset period (sliding, ends now) or a fixed custom range.
import { type Period, parsePeriod, periodRange } from './periods.ts';

export type Range = { from: number; to: number };

/** Shortest and longest window the buttons produce, in seconds. */
export const MIN_SPAN = 60;
export const MAX_SPAN = 5 * 365 * 86_400;

const whole = (v: string | null): number | null =>
  v !== null && /^\d+$/.test(v) ? Number(v) : null;

/**
 * The window from the address: `from` and `to` (unix seconds, from before to) make a fixed
 * custom range, otherwise `p` picks a preset that ends now.
 */
export function parseRange(
  params: URLSearchParams,
  now: number,
): { range: Range; custom: boolean; period: Period } {
  const period = parsePeriod(params.get('p'));
  const from = whole(params.get('from'));
  const to = whole(params.get('to'));
  if (from !== null && to !== null && to - from >= MIN_SPAN) {
    return { range: { from, to }, custom: true, period };
  }
  return { range: periodRange(period, now), custom: false, period };
}

/** Narrows to the middle half; never below MIN_SPAN. */
export function zoomIn(r: Range): Range {
  const span = r.to - r.from;
  if (span <= MIN_SPAN) return r;
  const half = Math.max(MIN_SPAN, Math.round(span / 2));
  const mid = Math.round((r.from + r.to) / 2);
  return { from: mid - Math.floor(half / 2), to: mid - Math.floor(half / 2) + half };
}

/** Doubles the span around the middle, never past the present and never beyond MAX_SPAN. */
export function zoomOut(r: Range, now: number): Range {
  const span = Math.min(MAX_SPAN, (r.to - r.from) * 2);
  const mid = Math.round((r.from + r.to) / 2);
  return clampToNow(
    { from: mid - Math.floor(span / 2), to: mid - Math.floor(span / 2) + span },
    now,
  );
}

/** Moves by half a window; the end stops at the present. */
export function shift(r: Range, direction: -1 | 1, now: number): Range {
  const step = Math.round((r.to - r.from) / 2) * direction;
  return clampToNow({ from: r.from + step, to: r.to + step }, now);
}

function clampToNow(r: Range, now: number): Range {
  return r.to > now ? { from: r.from - (r.to - now), to: now } : r;
}

/** Whether the range reaches the present (nothing "later" to move to). */
export const atNow = (r: Range, now: number) => r.to >= now - 1;

export const rangeParams = (r: Range) => ({ from: String(r.from), to: String(r.to) });

const pad = (n: number) => String(n).padStart(2, '0');

/** Unix seconds as the value of `<input type="datetime-local">` in the browser's time zone. */
export function toLocalInput(sec: number): string {
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The reverse; null for an empty or invalid value. */
export function fromLocalInput(value: string): number | null {
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}
