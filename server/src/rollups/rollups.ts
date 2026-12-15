// The rollup chain samples → 5m → 1h → 1d (ARCHITECTURE §6.4). Each level is computed from the
// one before, past a watermark; intervals that got late data are computed again.
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import { type Db, tx } from '../db/db.ts';

export type Level = {
  name: '5m' | '1h' | '1d';
  table: string;
  size: number;
  /** The table it is computed from. */
  source: string;
};

export const LEVELS: readonly Level[] = [
  { name: '5m', table: 'rollup_5m', size: 300, source: 'samples' },
  { name: '1h', table: 'rollup_1h', size: 3600, source: 'rollup_5m' },
  { name: '1d', table: 'rollup_1d', size: 86_400, source: 'rollup_1h' },
];

/** An interval is closed this long after its end: packets in flight still land in it. */
export const GRACE = 60;
/** Intervals of one level per run, so catching up after a pause stays in small transactions. */
export const MAX_INTERVALS = 288;

const floorTo = (ts: number, size: number) => Math.floor(ts / size) * size;

export function watermark(db: Db, level: string): number | null {
  const row = db.prepare('SELECT done FROM rollup_marks WHERE level = ?').get(level) as
    | { done: number }
    | undefined;
  return row?.done ?? null;
}

function aggregate(level: Level): string {
  const cols =
    level.source === 'samples'
      ? 'min(value), max(value), sum(value), count(*)'
      : 'min(min), max(max), sum(sum), sum(count)';
  return `INSERT OR REPLACE INTO ${level.table} (series_id, ts, min, max, sum, count)
    SELECT series_id, (ts / ${level.size}) * ${level.size} AS bucket, ${cols}
    FROM ${level.source} WHERE series_id = ? AND ts >= ? AND ts < ? GROUP BY bucket`;
}

/** Earliest data of the source, found per series through the primary key. */
function firstTs(db: Db, source: string): number | null {
  const row = db
    .prepare(
      `SELECT min((SELECT min(ts) FROM ${source} x WHERE x.series_id = s.id)) AS ts FROM series s`,
    )
    .get() as { ts: number | null };
  return row.ts;
}

/** How long the source table of a level is kept, seconds; 0 — forever. */
function keepSec({ config }: Ctx, source: string): number {
  if (source === 'samples') return config.retainRawHours * 3600;
  if (source === 'rollup_5m') return config.retain5mDays * 86_400;
  return config.retain1hDays * 86_400;
}

/** One pass over every level: closed intervals past the watermark, then dirty ones. */
export function runRollups(ctx: Ctx): void {
  const { db } = ctx;
  const now = nowSec(ctx.clock);
  const seriesIds = (db.prepare('SELECT id FROM series').all() as { id: number }[]).map(
    (r) => r.id,
  );
  LEVELS.forEach((level, i) => {
    const next = LEVELS[i + 1];
    const prev = LEVELS[i - 1];
    // A level never runs ahead of the one it is computed from.
    const sourceDone = prev ? watermark(db, prev.name) : now - GRACE;
    if (sourceDone === null) return;
    const until0 = floorTo(sourceDone, level.size);
    const stmt = db.prepare(aggregate(level));

    tx(db, () => {
      let from = watermark(db, level.name);
      if (from === null) {
        const first = firstTs(db, level.source);
        if (first === null) return;
        // Data older than the retention of its source is on its way out: nothing to catch up.
        const keep = keepSec(ctx, level.source);
        from = floorTo(keep > 0 ? Math.max(first, now - keep) : first, level.size);
      }
      const until = Math.min(until0, from + MAX_INTERVALS * level.size);
      if (until > from) {
        for (const id of seriesIds) stmt.run(id, from, until);
      }
      db.prepare(
        'INSERT INTO rollup_marks (level, done) VALUES (?, ?) ON CONFLICT (level) DO UPDATE SET done = excluded.done',
      ).run(level.name, Math.max(from, until));

      const dirty = db
        .prepare('SELECT series_id, ts FROM rollup_dirty WHERE level = ?')
        .all(level.name) as { series_id: number; ts: number }[];
      const nextDone = next ? watermark(db, next.name) : null;
      for (const d of dirty) {
        // An empty source interval (its samples gone) leaves the old row; nothing to recompute.
        stmt.run(d.series_id, d.ts, d.ts + level.size);
        if (next && nextDone !== null && d.ts < nextDone) markDirty(db, next, d.series_id, d.ts);
      }
      db.prepare('DELETE FROM rollup_dirty WHERE level = ?').run(level.name);
    });
  });
}

export function markDirty(db: Db, level: Level, seriesId: number, ts: number): void {
  db.prepare('INSERT OR IGNORE INTO rollup_dirty (level, series_id, ts) VALUES (?, ?, ?)').run(
    level.name,
    seriesId,
    floorTo(ts, level.size),
  );
}
