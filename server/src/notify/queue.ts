// Who gets a message about what, decided in the transaction that records the event
// (ARCHITECTURE §8.6, §8.7). Text is built later by send.ts.
import { hostScope, inScope } from '../access.ts';
import { type Clock, nowSec } from '../clock.ts';
import { type Db, tx } from '../db/db.ts';
import type { HostRow } from '../hosts/hosts.ts';
import { formatCondition, type Level, matches } from '../ingest/thresholds.ts';
import { createCurrent } from '../states/current.ts';
import { effective } from '../states/states.ts';
import type { UserRow } from '../users/users.ts';
import type { Item } from './texts.ts';

export type Channel = 'email' | 'telegram';
export type Channels = Record<Channel, boolean>;

type SeriesInfo = {
  id: number;
  graph_id: number;
  max_spec: string | null;
  stack: number;
  host_id: number;
  key: string;
  label: string;
  state: Level;
  state_since: number;
  warning: string;
  critical: string;
  warning_override: string | null;
  critical_override: string | null;
  gkey: string;
  title: string;
  category: string;
  base: number;
  vlabel: string;
};

const SERIES = `SELECT s.id, s.graph_id, s.max_spec, g.stack, g.host_id, s.key, s.label, s.state, s.state_since, s.warning, s.critical,
  s.warning_override, s.critical_override, g.key AS gkey, g.title, g.category, g.base, g.vlabel
  FROM series s JOIN graphs g ON g.id = s.graph_id`;

/** How bad a state is for "minimum level" (unknown counts as a warning). */
const rank = (state: string) => (state === 'critical' ? 2 : state === 'ok' ? 0 : 1);

/** Whether the user muted the host, or this series of it, at `now`. */
export const isMuted = (
  db: Db,
  userId: number,
  hostId: number,
  seriesId: number | null,
  now: number,
) =>
  !!db
    .prepare(
      `SELECT 1 FROM mutes WHERE user_id = ? AND host_id = ? AND (series_id IS NULL OR series_id = ?)
       AND (until IS NULL OR until > ?)`,
    )
    .get(userId, hostId, seriesId, now);

/** A series that has any threshold: only those make events (SERVER.md §8). */
const watched = (s: SeriesInfo) => {
  const e = effective(s);
  return e.warning.length + e.critical.length > 0;
};

export type Queue = ReturnType<typeof createQueue>;

/** channels() says which channels the server has: mail configured, a bot set. */
export function createQueue(db: Db, clock: Clock, channels: () => Channels) {
  const hostOf = (id: number) => db.prepare('SELECT * FROM hosts WHERE id = ?').get(id) as HostRow;

  /** Channels of a user that can carry a message now. */
  function channelsOf(u: UserRow): Channel[] {
    const on = channels();
    const out: Channel[] = [];
    if (on.email && u.notify_email) out.push('email');
    if (on.telegram && db.prepare('SELECT 1 FROM telegram_links WHERE user_id = ?').get(u.id)) {
      out.push('telegram');
    }
    return out;
  }

  /** Users who can see the target and have not muted it. */
  function audience(
    host: HostRow,
    now: number,
    category?: string,
    seriesId: number | null = null,
  ): UserRow[] {
    const users = db.prepare('SELECT * FROM users WHERE disabled_at IS NULL').all() as UserRow[];
    return users.filter((u) => {
      const scope = hostScope(db, u, host);
      return (
        scope !== null &&
        (category === undefined || inScope(scope, category)) &&
        !isMuted(db, u.id, host.id, seriesId, now)
      );
    });
  }

  function put(
    key: string,
    u: UserRow,
    host: HostRow,
    seriesId: number | null,
    item: Item,
    now: number,
  ) {
    for (const channel of channelsOf(u)) {
      db.prepare(
        `INSERT INTO outbox (dedup_key, user_id, channel, host_id, series_id, payload, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedup_key) DO NOTHING`,
      ).run(
        `${key}:${u.id}:${channel}`,
        u.id,
        channel,
        host.id,
        seriesId,
        JSON.stringify(item),
        now,
        now,
      );
    }
  }

  const hostItem = (kind: Item['kind'], host: HostRow, from: string | null, to: string): Item => ({
    kind,
    host: host.name,
    hostId: host.public_id,
    from,
    to,
    value: null,
    condition: null,
  });

  const seriesItem = (
    kind: Item['kind'],
    host: HostRow,
    s: SeriesInfo,
    from: string | null,
    to: string,
    value: number | null,
    condition: string | null,
  ): Item => ({
    kind,
    host: host.name,
    hostId: host.public_id,
    graph: { key: s.gkey, title: s.title, base: s.base, vlabel: s.vlabel },
    field: s.label,
    from,
    to,
    value,
    condition,
  });

  const current = createCurrent(db);

  /** The condition that holds for the value in the series' current state. */
  function firing(s: SeriesInfo, { value, max }: { value: number | null; max: number | null }) {
    if (value === null || (s.state !== 'warning' && s.state !== 'critical')) return null;
    const c = effective(s)[s.state].find((c) => matches(c, value, max));
    return c ? formatCondition(c) : null;
  }

  /** Whether the series went critical in the problem that this recovery ends. */
  function wasCritical(seriesId: number, beforeEventId: number): boolean {
    const lastOk = db
      .prepare(
        "SELECT coalesce(max(id), 0) AS id FROM alert_events WHERE series_id = ? AND id < ? AND to_state = 'ok'",
      )
      .get(seriesId, beforeEventId) as { id: number };
    return !!db
      .prepare(
        "SELECT 1 FROM alert_events WHERE series_id = ? AND id > ? AND id < ? AND to_state = 'critical'",
      )
      .get(seriesId, lastOk.id, beforeEventId);
  }

  return {
    queueReport(
      hostId: number,
      report: NonNullable<Item['report']>,
      ts: number,
      from: string,
      to: string,
      criticalInIncident: boolean,
    ): void {
      const host = hostOf(hostId);
      if (host.archived_at !== null || host.deleted_at !== null) return;
      const now = nowSec(clock);
      const item: Item = { ...hostItem('event', host, from, to), report };
      for (const u of audience(host, now, report.category)) {
        const min = u.notify_level === 'critical' ? 2 : 1;
        if (Math.max(rank(from), rank(to)) >= min || (to === 'ok' && criticalInIncident)) {
          put(`report:${report.id}:${ts}`, u, host, null, item, now);
        }
      }
    },

    /** An alert_events row was written: queue it for everyone who should hear. Same transaction. */
    queueEvent(eventId: number): void {
      const now = nowSec(clock);
      const e = db.prepare('SELECT * FROM alert_events WHERE id = ?').get(eventId) as {
        host_id: number;
        series_id: number | null;
        from_state: string;
        to_state: string;
        value: number | null;
        condition: string | null;
      };
      const host = hostOf(e.host_id);
      if (host.archived_at !== null || host.deleted_at !== null) return;
      if (e.series_id === null) {
        // A host that may be off on purpose: the event stays in the journal, nobody is told.
        if (host.may_be_off) return;
        // Hosts going down or coming back are for everyone in the audience, whatever their level.
        const item = hostItem('event', host, e.from_state, e.to_state);
        for (const u of audience(host, now)) put(`event:${eventId}`, u, host, null, item, now);
        return;
      }
      const s = db.prepare(`${SERIES} WHERE s.id = ?`).get(e.series_id) as SeriesInfo;
      const item = seriesItem('event', host, s, e.from_state, e.to_state, e.value, e.condition);
      for (const u of audience(host, now, s.category, s.id)) {
        const min = u.notify_level === 'critical' ? 2 : 1;
        // Told about the problem at this level before? Then the way out is news too.
        const wanted =
          rank(e.to_state) >= min ||
          rank(e.from_state) >= min ||
          (e.to_state === 'ok' && min === 2 && wasCritical(s.id, eventId));
        if (wanted) put(`event:${eventId}`, u, host, s.id, item, now);
      }
    },

    /** Mutes that ran out: one message per user with whatever is still wrong. */
    resumeMutes(): void {
      const now = nowSec(clock);
      tx(db, () => {
        const ended = db
          .prepare('SELECT * FROM mutes WHERE until IS NOT NULL AND until <= ?')
          .all(now) as { id: number; user_id: number; host_id: number; series_id: number | null }[];
        for (const m of ended) {
          db.prepare('DELETE FROM mutes WHERE id = ?').run(m.id);
          const u = db
            .prepare('SELECT * FROM users WHERE id = ? AND disabled_at IS NULL')
            .get(m.user_id) as UserRow | undefined;
          const host = hostOf(m.host_id);
          if (!u || host.archived_at !== null || host.deleted_at !== null) continue;
          if (host.state === 'down') {
            // While the host is down its series say nothing (§8.1).
            if (m.series_id === null && !host.may_be_off) {
              put(`resume:${m.id}`, u, host, null, hostItem('resume', host, null, 'down'), now);
            }
            continue;
          }
          const rows = db
            .prepare(
              `${SERIES} WHERE g.host_id = ? AND g.hidden = 0 AND s.state != 'ok'
               AND (? IS NULL OR s.id = ?)`,
            )
            .all(host.id, m.series_id, m.series_id) as SeriesInfo[];
          for (const s of rows.filter(watched)) {
            const cur = s.state === 'unknown' ? { value: null, max: null } : current(s);
            const item = seriesItem('resume', host, s, null, s.state, cur.value, firing(s, cur));
            put(`resume:${m.id}:${s.id}`, u, host, s.id, item, now);
          }
        }
      });
    },

    /** Series still critical and hosts still down get a reminder every `hours`. */
    remind(hours: number): void {
      if (hours === 0) return;
      const now = nowSec(clock);
      const period = hours * 3600;
      tx(db, () => {
        const hosts = db
          .prepare(
            `SELECT * FROM hosts WHERE state = 'down' AND archived_at IS NULL AND deleted_at IS NULL
             AND may_be_off = 0 AND ? - state_since >= ?`,
          )
          .all(now, period) as HostRow[];
        for (const host of hosts) {
          const n = Math.floor((now - (host.state_since as number)) / period);
          const item = hostItem('remind', host, null, 'down');
          for (const u of audience(host, now)) {
            put(`remind:h${host.id}:${host.state_since}:${n}`, u, host, null, item, now);
          }
        }
        const rows = db
          .prepare(
            `${SERIES} JOIN hosts h ON h.id = g.host_id
             WHERE s.state = 'critical' AND h.state = 'up' AND h.archived_at IS NULL
             AND h.deleted_at IS NULL AND g.hidden = 0 AND ? - s.state_since >= ?`,
          )
          .all(now, period) as SeriesInfo[];
        for (const s of rows.filter(watched)) {
          const host = hostOf(s.host_id);
          const n = Math.floor((now - s.state_since) / period);
          const cur = current(s);
          const item = seriesItem('remind', host, s, null, 'critical', cur.value, firing(s, cur));
          for (const u of audience(host, now, s.category, s.id)) {
            put(`remind:${s.id}:${s.state_since}:${n}`, u, host, s.id, item, now);
          }
        }
      });
    },
  };
}
