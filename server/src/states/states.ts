// States of series and hosts (ARCHITECTURE §8). A sample is judged as it is written, in the
// ingest transaction; a loop commits states that held long enough, notices silent series and
// hosts that went down.
import type { Clock } from '../clock.ts';
import { nowSec } from '../clock.ts';
import type { Config } from '../config.ts';
import { type Db, tx } from '../db/db.ts';
import {
  type Condition,
  evaluate,
  formatCondition,
  type Level,
  matches,
  parseCondition,
} from '../ingest/thresholds.ts';
import type { Queue } from '../notify/queue.ts';
import { logEvent } from '../system-events.ts';

type Mem = {
  /** Agent time of the freshest sample: older ones are stored but judge nothing (§8.4). */
  latestTs: number;
  /** Hub time of the freshest sample, for silence. */
  seenAt: number;
  value: number | null;
  /** The maximum of the same sample, for conditions in %. */
  max: number | null;
  /** A state waiting for LOOQ_ALERT_DELAY_SEC before it counts (§8.3). */
  pending: { state: Level; since: number } | null;
  /** Events of this series are being held back (LOOQ_SERIES_EVENTS_PER_HOUR), journaled once. */
  throttled?: boolean;
  /** The series with parsed conditions; dropped by invalidate() when descriptions change. */
  judged?: Judged;
};

type SeriesStateRow = {
  id: number;
  host_id: number;
  state: Level;
  warning: string;
  critical: string;
  warning_override: string | null;
  critical_override: string | null;
  interval: number;
  hidden: number;
  archived_at: number | null;
  /** Hub time of the host's last packet. */
  host_seen: number | null;
  /** When the host last became up. */
  host_since: number | null;
};

const SERIES = `SELECT s.id, g.host_id, s.state, s.warning, s.critical, s.warning_override,
  s.critical_override, g.interval, g.hidden, h.archived_at, h.last_seen AS host_seen,
  h.state_since AS host_since
  FROM series s JOIN graphs g ON g.id = s.graph_id JOIN hosts h ON h.id = g.host_id`;

const conditions = (json: string): Condition[] =>
  (JSON.parse(json) as string[]).map(parseCondition).filter((c): c is Condition => c !== null);

/** Conditions in force: the override if set, otherwise the plugin's (ARCHITECTURE §3.5). */
export function effective(r: {
  warning: string;
  critical: string;
  warning_override: string | null;
  critical_override: string | null;
}) {
  return {
    warning: conditions(r.warning_override ?? r.warning),
    critical: conditions(r.critical_override ?? r.critical),
  };
}

type Judged = { r: SeriesStateRow; warning: Condition[]; critical: Condition[]; watched: boolean };

function judge(r: SeriesStateRow): Judged {
  const e = effective(r);
  // A series is watched when it has any condition: only then its changes are events.
  return { r, ...e, watched: e.warning.length + e.critical.length > 0 };
}

export type States = ReturnType<typeof createStates>;

export function createStates(
  db: Db,
  config: Config,
  clock: Clock,
  notify: Pick<Queue, 'queueEvent'>,
) {
  /** Silence counts from the latest of the last packet, the hub start and the end of VACUUM. */
  let resumedAt = nowSec(clock);
  const mem = new Map<number, Mem>();
  let stmts: ReturnType<typeof prepare> | undefined;

  function prepare() {
    return {
      series: db.prepare(`${SERIES} WHERE s.id = ?`),
      setSeries: db.prepare('UPDATE series SET state = ?, state_since = ? WHERE id = ?'),
      event: db.prepare(
        `INSERT INTO alert_events (host_id, series_id, from_state, to_state, value, condition, ts)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ),
      lastEvent: db.prepare(
        'SELECT to_state FROM alert_events WHERE series_id = ? ORDER BY id DESC LIMIT 1',
      ),
      recent: db.prepare('SELECT count(*) AS n FROM alert_events WHERE series_id = ? AND ts > ?'),
      host: db.prepare('SELECT state, archived_at FROM hosts WHERE id = ?'),
      setHost: db.prepare('UPDATE hosts SET state = ?, state_since = ? WHERE id = ?'),
    };
  }
  const s = () => {
    stmts ??= prepare();
    return stmts;
  };

  const memOf = (id: number): Mem => {
    let m = mem.get(id);
    if (!m) {
      m = {
        latestTs: Number.NEGATIVE_INFINITY,
        seenAt: resumedAt,
        value: null,
        max: null,
        pending: null,
      };
      mem.set(id, m);
    }
    return m;
  };

  /** The condition that gave the level, for the event and the notification. */
  function firing(
    j: Judged,
    level: Level,
    value: number | null,
    max: number | null,
  ): string | null {
    if (value === null || (level !== 'warning' && level !== 'critical')) return null;
    const c = j[level].find((c) => matches(c, value, max));
    return c ? formatCondition(c) : null;
  }

  /**
   * A plugin that crosses its threshold over and over must not flood the journal and the outbox:
   * beyond the limit the state still changes, but no event is made until the hour passes.
   */
  function eventAllowed(j: Judged, now: number, m: Mem): boolean {
    const { n } = s().recent.get(j.r.id, now - 3600) as { n: number };
    if (n < config.seriesEventsPerHour) {
      m.throttled = false;
      return true;
    }
    if (!m.throttled) {
      m.throttled = true;
      logEvent({ db, clock }, 'series.events_throttled', null, {
        hostId: j.r.host_id,
        seriesId: j.r.id,
        limit: config.seriesEventsPerHour,
      });
    }
    return false;
  }

  function commit(j: Judged, to: Level, now: number, m: Mem) {
    const r = j.r;
    s().setSeries.run(to, now, r.id);
    // Events follow the problem, not just the watching: a recovery needs an alert before it,
    // and a series no longer watched still closes the problem it left open.
    const last = s().lastEvent.get(r.id) as { to_state: string } | undefined;
    const open = last !== undefined && last.to_state !== 'ok';
    const wanted = j.watched ? to !== 'ok' || open : open;
    if (wanted && eventAllowed(j, now, m)) {
      const { lastInsertRowid } = s().event.run(
        r.host_id,
        r.id,
        r.state,
        to,
        to === 'unknown' ? null : m.value,
        firing(j, to, m.value, m.max),
        now,
      );
      notify.queueEvent(Number(lastInsertRowid));
    }
    r.state = to;
    m.pending = null;
  }

  function hostEvent(hostId: number, from: string, to: string, now: number) {
    const { lastInsertRowid } = s().event.run(hostId, null, from, to, null, null, now);
    notify.queueEvent(Number(lastInsertRowid));
  }

  /** A new level counts once it held for the delay; the same level as now clears a pending one. */
  function consider(j: Judged, level: Level, now: number, m: Mem, since = now) {
    if (level === j.r.state) {
      m.pending = null;
      return;
    }
    if (m.pending?.state !== level) m.pending = { state: level, since };
    if (now - m.pending.since >= config.alertDelaySec) commit(j, level, now, m);
  }

  return {
    /**
     * A field value as ingest writes it (null is U) and the maximum of its sample for conditions
     * in % (null: none). Runs inside the ingest transaction.
     */
    observe(seriesId: number, ts: number, value: number | null, now: number, max: number | null) {
      const m = memOf(seriesId);
      if (ts < m.latestTs) return;
      m.latestTs = ts;
      m.seenAt = now;
      m.value = value;
      m.max = max;
      m.judged ??= judge(s().series.get(seriesId) as SeriesStateRow);
      const j = m.judged;
      // Hidden graphs and archived hosts take no part in states (§8.5, §10.2).
      if (j.r.hidden || j.r.archived_at !== null) return;
      consider(j, evaluate(value, j.warning, j.critical, max), now, m);
    },

    /** A packet from the host. Runs inside the ingest transaction. */
    hostSeen(hostId: number, now: number) {
      const h = s().host.get(hostId) as { state: string | null; archived_at: number | null };
      if (h.state === 'up') return;
      s().setHost.run('up', now, hostId);
      // The first packet ever is no event; an archived host has none (§10.2).
      if (h.state === 'down' && h.archived_at === null) {
        hostEvent(hostId, 'down', 'up', now);
      }
    },

    /** The loop: hosts gone silent are down, silent series unknown, pending states commit. */
    tick() {
      const now = nowSec(clock);
      tx(db, () => {
        const hosts = db
          .prepare(
            "SELECT id, last_seen, archived_at FROM hosts WHERE state = 'up' AND deleted_at IS NULL",
          )
          .all() as { id: number; last_seen: number; archived_at: number | null }[];
        for (const h of hosts) {
          if (now - Math.max(h.last_seen, resumedAt) <= config.hostDownSec) continue;
          s().setHost.run('down', now, h.id);
          if (h.archived_at === null) hostEvent(h.id, 'up', 'down', now);
        }

        // Series of hosts that are up: while a host is down, only its own event counts (§8.1).
        const staleBefore = now - config.staleDays * 86_400;
        const rows = db
          .prepare(
            `${SERIES} WHERE h.state = 'up' AND h.deleted_at IS NULL AND h.archived_at IS NULL
             AND g.hidden = 0 AND g.last_seen >= ?`,
          )
          .all(staleBefore) as SeriesStateRow[];
        for (const r of rows) {
          const m = memOf(r.id);
          m.judged ??= judge(r);
          // Silence starts when the series is overdue, not when a tick notices it, and counts
          // only while the host keeps sending: a host gone quiet as a whole is just down (§8.5).
          // A host that just came back gets the series' whole period to report again.
          const silentAt =
            Math.max(m.seenAt, resumedAt, r.host_since ?? 0) + Math.max(3 * r.interval, 60);
          if (now > silentAt && (r.host_seen ?? 0) > silentAt) {
            consider(m.judged, 'unknown', now, m, silentAt);
          } else if (m.pending && now - m.pending.since >= config.alertDelaySec) {
            commit(m.judged, m.pending.state, now, m);
          }
        }
      });
    },

    /**
     * Thresholds of a series were edited: its last value is judged again at once. The delay is
     * for noisy samples, not for a deliberate edit. Runs inside the caller's transaction.
     */
    rejudge(seriesId: number) {
      const m = mem.get(seriesId);
      if (!m || m.value === null) return;
      const j = judge(s().series.get(seriesId) as SeriesStateRow);
      m.judged = j;
      // A silent series stays unknown until it reports again.
      if (j.r.hidden || j.r.archived_at !== null || j.r.state === 'unknown') return;
      const level = evaluate(m.value, j.warning, j.critical, m.max);
      if (level !== j.r.state) commit(j, level, nowSec(clock), m);
      else m.pending = null;
    },

    /** Thresholds, hiding or archiving changed: series are read again from the database. */
    invalidate() {
      for (const m of mem.values()) m.judged = undefined;
    },

    /** Series erased from the database (a purged host): their memory goes too, ids may be reused. */
    forget(seriesIds: number[]) {
      for (const id of seriesIds) mem.delete(id);
    },

    /** After VACUUM: silence counts again from now (§8.2). */
    resume() {
      resumedAt = nowSec(clock);
    },
  };
}
