// Writes parsed packets (ARCHITECTURE §6.3) through an in-memory cache of descriptions, so a
// usual packet only inserts samples.
import type { StatementSync } from 'node:sqlite';
import { hashToken } from '../auth/crypto.ts';
import type { Config } from '../config.ts';
import { type Db, tx } from '../db/db.ts';
import type { Queue } from '../notify/queue.ts';
import { createReportWriter } from '../reports/reports.ts';
import { LEVELS } from '../rollups/rollups.ts';
import type { States } from '../states/states.ts';
import { type Field, type Graph, type Info, maxText, type Packet, type Warning } from './parse.ts';
import { formatCondition } from './thresholds.ts';

/** Samples of one tick lie closer than this; the buffer's ticks are a period (10 s) apart. */
const SAME_TICK_SEC = 10;

const LEVEL_5M = LEVELS[0] as (typeof LEVELS)[number];

/** last_seen of graphs and series is written only when it moved this far (SERVER.md §3). */
export const LAST_SEEN_STEP = 60;

type SeriesEntry = {
  id: number;
  meta: string;
  lastSeen: number;
  /** Previous raw value of a COUNTER: memory only, one point per counter is lost on restart. */
  prev?: { ts: number; raw: number };
};

type GraphEntry = { id: number; meta: string; lastSeen: number; fields: Map<string, SeriesEntry> };

type HostEntry = {
  id: number;
  graphs: Map<string, GraphEntry>;
  seriesCount: number;
  info: Required<{ [K in keyof Info]: string | null }>;
  ip: string | null;
  /** Warnings of the last packet that had any, shown on the host page. */
  warnings: { at: number; items: Warning[] } | null;
};

export type IngestResult = { accepted: number; warnings: Warning[] };

type GraphRow = Omit<Graph, 'stack' | 'share' | 'fields'> & {
  id: number;
  stack: number;
  last_seen: number;
};

type SeriesRow = {
  id: number;
  graph_id: number;
  key: string;
  label: string;
  type: string;
  position: number;
  warning: string;
  critical: string;
  max_spec: string | null;
  last_seen: number;
};

const graphMeta = (g: Graph) =>
  JSON.stringify([g.plugin, g.title, g.vlabel, g.category, g.interval, g.base, g.stack]);

const conditions = (f: Field) => ({
  warning: JSON.stringify(f.warning.map(formatCondition)),
  critical: JSON.stringify(f.critical.map(formatCondition)),
});

const seriesMeta = (
  label: string,
  type: string,
  position: number,
  w: string,
  c: string,
  max: string | null,
) => JSON.stringify([label, type, position, w, c, max]);

/**
 * The maximum a value of `f` is a share of (ARCHITECTURE §3.3), taken from the same sample:
 * a number, the value of the referenced field, or the total of a stack. `total` is the stack's
 * sum, computed once per graph.
 */
function maxOf(g: Graph, f: Field, total: number | null): number | null {
  const m = f.max;
  if (m === null) return total;
  if ('num' in m) return m.num;
  const v = g.fields.find((x) => x.key === m.ref)?.value;
  return typeof v === 'number' ? v : null;
}

const stackTotal = (g: Graph) => {
  let sum = 0;
  for (const f of g.fields) if (typeof f.value === 'number') sum += f.value;
  return sum;
};

/**
 * How old a sample may be: raw retention less a margin (an hour, or half of a shorter retention),
 * so a sample at the very edge cannot recompute a rollup interval retention has started to cut.
 */
export const acceptRawSec = (retainHours: number) =>
  retainHours * 3600 - Math.min(3600, (retainHours * 3600) / 2);

export type Ingest = ReturnType<typeof createIngest>;

export function createIngest(
  db: Db,
  config: Pick<Config, 'maxSeries' | 'maxFutureSec' | 'retainRawHours'>,
  states: States,
  queue: Queue,
) {
  const { maxSeries } = config;
  const writeReport = createReportWriter(db, queue);
  const tokens = new Map<string, number>();
  const hosts = new Map<number, HostEntry>();
  let stmts: ReturnType<typeof prepare> | undefined;

  function prepare() {
    const p = (sql: string): StatementSync => db.prepare(sql);
    return {
      hostByToken: p('SELECT id FROM hosts WHERE token_hash = ? AND deleted_at IS NULL'),
      hostRow: p(
        'SELECT hostname, agent_version, os, os_version, arch, ip FROM hosts WHERE id = ?',
      ),
      graphsOf: p('SELECT * FROM graphs WHERE host_id = ?'),
      seriesOf: p(
        'SELECT s.* FROM series s JOIN graphs g ON g.id = s.graph_id WHERE g.host_id = ?',
      ),
      seen: p('UPDATE hosts SET last_seen = ?, clock_skew = coalesce(?, clock_skew) WHERE id = ?'),
      info: p(
        'UPDATE hosts SET hostname = ?, agent_version = ?, os = ?, os_version = ?, arch = ? WHERE id = ?',
      ),
      setIp: p('UPDATE hosts SET ip = ? WHERE id = ?'),
      insertGraph: p(
        `INSERT INTO graphs (host_id, key, plugin, title, vlabel, category, interval, base, stack, last_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ),
      updateGraph: p(
        `UPDATE graphs SET plugin = ?, title = ?, vlabel = ?, category = ?, interval = ?, base = ?,
         stack = ?, last_seen = max(last_seen, ?) WHERE id = ?`,
      ),
      graphSeen: p('UPDATE graphs SET last_seen = ? WHERE id = ? AND last_seen < ?'),
      insertSeries: p(
        `INSERT INTO series (graph_id, key, label, type, position, warning, critical, max_spec, last_seen, state_since)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ),
      updateSeries: p(
        `UPDATE series SET label = ?, type = ?, position = ?, warning = ?, critical = ?, max_spec = ?,
         last_seen = max(last_seen, ?) WHERE id = ?`,
      ),
      seriesSeen: p('UPDATE series SET last_seen = ? WHERE id = ? AND last_seen < ?'),
      sample: p('INSERT OR IGNORE INTO samples (series_id, ts, value) VALUES (?, ?, ?)'),
      rolled: p("SELECT done FROM rollup_marks WHERE level = '5m'"),
      dirty: p("INSERT OR IGNORE INTO rollup_dirty (level, series_id, ts) VALUES ('5m', ?, ?)"),
    };
  }
  const s = () => {
    stmts ??= prepare();
    return stmts;
  };

  /** Host id of a token, or null for an unknown, revoked or deleted host. */
  function authenticate(token: string): number | null {
    const hash = hashToken(token);
    const key = hash.toString('hex');
    const cached = tokens.get(key);
    if (cached !== undefined) return cached;
    const row = s().hostByToken.get(hash) as { id: number } | undefined;
    if (!row) return null;
    tokens.set(key, row.id);
    return row.id;
  }

  function load(hostId: number): HostEntry {
    const cached = hosts.get(hostId);
    if (cached) return cached;
    const h = s().hostRow.get(hostId) as Record<string, string | null>;
    const entry: HostEntry = {
      id: hostId,
      graphs: new Map(),
      seriesCount: 0,
      info: {
        hostname: h.hostname ?? null,
        version: h.agent_version ?? null,
        os: h.os ?? null,
        osVersion: h.os_version ?? null,
        arch: h.arch ?? null,
      },
      ip: h.ip ?? null,
      warnings: null,
    };
    const byId = new Map<number, GraphEntry>();
    for (const g of s().graphsOf.all(hostId) as GraphRow[]) {
      const ge: GraphEntry = {
        id: g.id,
        meta: graphMeta({ ...g, stack: !!g.stack, share: false, fields: [] }),
        lastSeen: g.last_seen,
        fields: new Map(),
      };
      entry.graphs.set(g.key, ge);
      byId.set(g.id, ge);
    }
    for (const r of s().seriesOf.all(hostId) as SeriesRow[]) {
      byId.get(r.graph_id)?.fields.set(r.key, {
        id: r.id,
        meta: seriesMeta(r.label, r.type, r.position, r.warning, r.critical, r.max_spec),
        lastSeen: r.last_seen,
      });
      entry.seriesCount++;
    }
    hosts.set(hostId, entry);
    return entry;
  }

  function write(
    hostId: number,
    packet: Packet,
    now: number,
    ip: string | null = null,
  ): IngestResult {
    const st = s();
    const host = load(hostId);
    const warnings = [...packet.warnings];
    let accepted = 0;
    let limitWarned = false;

    tx(db, () => {
      // A sample older than the 5m watermark makes its interval roll up again (ARCHITECTURE §6.3).
      const rolled = (st.rolled.get() as { done: number } | undefined)?.done ?? null;
      states.hostSeen(hostId, now);
      // Future timestamps would block fresh samples. Only graphs have a raw retention window.
      const newest = now + config.maxFutureSec;
      const oldest =
        config.retainRawHours > 0 ? now - acceptRawSec(config.retainRawHours) : -Infinity;
      let future = 0;
      let ancient = 0;
      for (const sample of packet.samples) {
        const ts = sample.ts;
        if (ts > newest) {
          future++;
          continue;
        }
        for (const report of sample.reports) writeReport(hostId, ts, report);
        if (ts < oldest) {
          if (sample.graphs.length > 0 || sample.reports.length === 0) ancient++;
          continue;
        }
        for (const g of sample.graphs) {
          const meta = graphMeta(g);
          const stack = g.stack ? 1 : 0;
          let ge = host.graphs.get(g.key);
          if (ge && ge.meta !== meta) {
            st.updateGraph.run(
              g.plugin,
              g.title,
              g.vlabel,
              g.category,
              g.interval,
              g.base,
              stack,
              ts,
              ge.id,
            );
            ge.meta = meta;
            ge.lastSeen = Math.max(ge.lastSeen, ts);
          } else if (ge && ts - ge.lastSeen >= LAST_SEEN_STEP) {
            st.graphSeen.run(ts, ge.id, ts);
            ge.lastSeen = ts;
          }

          const total = g.stack ? stackTotal(g) : null;
          const rows: Row[] = [];
          for (const [position, f] of g.fields.entries()) {
            const { warning, critical } = conditions(f);
            const max = maxText(f.max);
            const fmeta = seriesMeta(f.label, f.type, position, warning, critical, max);
            let se = ge?.fields.get(f.key);
            if (!se) {
              if (host.seriesCount >= maxSeries) {
                if (!limitWarned) {
                  warnings.push({
                    line: 0,
                    message: `series limit of ${maxSeries} per host reached, new series such as ${g.key}.${f.key} are rejected`,
                  });
                  limitWarned = true;
                }
                continue;
              }
              // A graph exists only with a series: it is created by its first accepted one.
              if (!ge) {
                const row = st.insertGraph.get(
                  hostId,
                  g.key,
                  g.plugin,
                  g.title,
                  g.vlabel,
                  g.category,
                  g.interval,
                  g.base,
                  stack,
                  ts,
                ) as { id: number };
                ge = { id: row.id, meta, lastSeen: ts, fields: new Map() };
                host.graphs.set(g.key, ge);
              }
              const row = st.insertSeries.get(
                ge.id,
                f.key,
                f.label,
                f.type,
                position,
                warning,
                critical,
                max,
                ts,
                now,
              ) as { id: number };
              se = { id: row.id, meta: fmeta, lastSeen: ts };
              ge.fields.set(f.key, se);
              host.seriesCount++;
            } else if (se.meta !== fmeta) {
              st.updateSeries.run(f.label, f.type, position, warning, critical, max, ts, se.id);
              states.invalidate();
              se.meta = fmeta;
              se.lastSeen = Math.max(se.lastSeen, ts);
            } else if (ts - se.lastSeen >= LAST_SEEN_STEP) {
              st.seriesSeen.run(ts, se.id, ts);
              se.lastSeen = ts;
            }

            if (f.value === undefined) continue;
            // Every counter is rated now, also in a graph that is not stored: its previous value moves on.
            const value =
              f.value === null
                ? null
                : f.type === 'COUNTER'
                  ? rate(se, ts, f.value, g.interval)
                  : f.value;
            rows.push({ id: se.id, value, u: f.value === null, max: maxOf(g, f, total) });
          }
          if (g.share) toShares(rows, Math.max(g.fields.length, ge?.fields.size ?? 0));
          for (const r of rows) {
            if (r.u) {
              states.observe(r.id, ts, null, now, null);
              continue;
            }
            // A counter without a rate (first value, reset, gap) is not U: nothing to judge.
            if (r.value === null) continue;
            states.observe(r.id, ts, r.value, now, r.max);
            const added = Number(st.sample.run(r.id, ts, r.value).changes);
            if (added && rolled !== null && ts < rolled)
              st.dirty.run(r.id, ts - (ts % LEVEL_5M.size));
            accepted += added;
          }
        }
      }
      if (future > 0)
        warnings.push({
          line: 0,
          message: `${future} sample(s) more than ${config.maxFutureSec} s ahead of the Hub clock dropped`,
        });
      if (ancient > 0)
        warnings.push({
          line: 0,
          message: `${ancient} sample(s) older than ${acceptRawSec(config.retainRawHours) / 3600} h dropped`,
        });

      const info = { ...host.info };
      for (const [k, v] of Object.entries(packet.info)) info[k as keyof Info] = v;
      if (JSON.stringify(info) !== JSON.stringify(host.info)) {
        st.info.run(info.hostname, info.version, info.os, info.osVersion, info.arch, hostId);
        host.info = info;
      }
      if (ip !== null && ip !== host.ip) {
        st.setIp.run(ip, hostId);
        host.ip = ip;
      }
      // A packet from the buffer is legitimately late; only one tick shows the skew. A tick is
      // several samples of times a few seconds apart (each plugin is stamped with its own), the
      // buffer holds ticks a period apart.
      // ponytail: a single late tick right after an outage skews once; a median if it shows.
      const times = packet.samples.map((s) => s.ts);
      const live = times.length > 0 && Math.max(...times) - Math.min(...times) < SAME_TICK_SEC;
      st.seen.run(now, live ? now - Math.max(...times) : null, hostId);
    });

    if (warnings.length > 0) host.warnings = { at: now, items: warnings };
    return { accepted, warnings };
  }

  return {
    authenticate,
    write,
    /** Warnings of the last packet that had any. */
    warningsOf: (hostId: number) => hosts.get(hostId)?.warnings ?? null,
    /** Forget a host after its token or descriptions changed outside ingest. */
    drop(hostId: number) {
      hosts.delete(hostId);
      for (const [k, id] of tokens) if (id === hostId) tokens.delete(k);
    },
  };
}

/** A field's value of one sample, ready to be stored: null is no point, unless `u` (the field said U). */
type Row = { id: number; value: number | null; u: boolean; max: number | null };

/**
 * `share yes` (ARCHITECTURE §3.2): the values become shares of their sum in %. They are rates of
 * time counters, which a virtual machine can lose a part of, so the sum of a graph is not always
 * the whole; a share is. Without all the fields the graph is known to have (a missing one would
 * leave the others a share of too little), a rate for each, or a positive sum there is no share,
 * and no point is stored.
 */
function toShares(rows: Row[], fields: number) {
  const values = rows.filter((r) => !r.u).map((r) => r.value);
  const whole = rows.length === fields && values.every((v): v is number => v !== null);
  const sum = whole ? (values as number[]).reduce((a, b) => a + b, 0) : 0;
  for (const r of rows) {
    if (r.u) continue;
    r.value = sum > 0 && r.value !== null ? (r.value / sum) * 100 : null;
  }
}

/**
 * Rate per second of a COUNTER (ARCHITECTURE §3.4), or null when no point is stored: first
 * value, a reset (the value went down), or a gap longer than two periods.
 */
function rate(se: SeriesEntry, ts: number, raw: number, interval: number): number | null {
  const prev = se.prev;
  // A sample not newer than the previous one is a resend or out of order: nothing to compute.
  if (prev && ts <= prev.ts) return null;
  se.prev = { ts, raw };
  if (!prev || raw < prev.raw || ts - prev.ts > 2 * interval) return null;
  const r = (raw - prev.raw) / (ts - prev.ts);
  // Huge values of both signs can overflow to Infinity, which is stored nowhere.
  return Number.isFinite(r) ? r : null;
}
