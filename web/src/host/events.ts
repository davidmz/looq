// Wording of the host's event feed (GET /events).
import type { EventItem } from '../api/types.ts';
import { formatCondition, formatValue } from '../charts/format.ts';
import { fmt } from '../i18n/format.ts';
import type { Locale } from '../i18n/i18n.tsx';
import type { Dict } from '../i18n/ru.ts';

/** Two lines for one event: what happened and, for a series, the value that caused it. */
export function describeEvent(
  e: EventItem,
  t: Dict,
  locale: Locale,
  base: 1000 | 1024 = 1000,
): { title: string; detail: string | null } {
  if (e.graph === null) {
    return { title: e.to === 'down' ? t.events.down : t.events.up, detail: null };
  }
  const word = (s: string) => (t.status as Record<string, string>)[s] ?? s;
  const where = e.field ? `${e.graph.title} · ${e.field.label}` : e.graph.title;
  const parts = [
    e.value === null ? null : fmt(t.events.value, { value: formatValue(e.value, base, locale) }),
    e.condition ? `(${formatCondition(e.condition, base, locale)})` : null,
  ].filter(Boolean);
  return {
    title: `${where}: ${word(e.from)} → ${word(e.to)}`,
    detail: parts.length > 0 ? parts.join(' ') : null,
  };
}

/** "21–40 of 95": the window of a page, empty list as 0–0. */
export function pageLabel(t: Dict, offset: number, count: number, total: number): string {
  return fmt(t.events.shown, {
    from: count === 0 ? 0 : offset + 1,
    to: offset + count,
    total,
  });
}
