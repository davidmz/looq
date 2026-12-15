export type MuteLength = 'hour' | 'day' | 'forever';

/** The `until` of a mute (unix seconds, null = until cancelled) for a chosen length. */
export function muteUntil(length: MuteLength, nowSec: number): number | null {
  if (length === 'forever') return null;
  return nowSec + (length === 'hour' ? 3600 : 86_400);
}

/** What a mute covers, as the parts of its label: the host, then the graph and field if any. */
export function muteScope(m: { graph: string | null; field: string | null }): string | null {
  if (m.graph === null) return null;
  return m.field === null ? m.graph : `${m.graph}.${m.field}`;
}

type MuteLike = { host: string; graph: string | null; field: string | null; until: number | null };

/**
 * The mute in force for a host (no graph given) or one field of it, if any. A mute whose time has
 * passed may still be in a list that was fetched a minute ago: it does not count.
 */
export function activeMute<T extends MuteLike>(
  mutes: T[],
  host: string,
  nowSec: number,
  graph?: string,
  field?: string,
): T | undefined {
  return mutes.find(
    (m) =>
      m.host === host &&
      m.graph === (graph ?? null) &&
      m.field === (field ?? null) &&
      (m.until === null || m.until > nowSec),
  );
}

/** When a mute ends: the time of day if that is today, with the date otherwise. */
export function untilText(untilSec: number, nowSec: number, locale: string): string {
  const day = (s: number) => new Date(s * 1000).toDateString();
  return new Intl.DateTimeFormat(
    locale,
    day(untilSec) === day(nowSec)
      ? { hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
  ).format(untilSec * 1000);
}
