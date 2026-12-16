// Points of a graph for a time range (ARCHITECTURE §6.5).
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import type { Config } from '../config.ts';
import type { GraphRow } from './graphs.ts';

export type Point = [number, number | null, number | null, number | null];

/**
 * Inserts a point of nulls into every gap longer than two steps, so the chart breaks the line
 * there instead of drawing across missing data.
 */
export function withGaps(points: Point[], step: number): Point[] {
  const out: Point[] = [];
  let prev: number | undefined;
  for (const p of points) {
    if (prev !== undefined && p[0] - prev > 2 * step) out.push([prev + step, null, null, null]);
    out.push(p);
    prev = p[0];
  }
  return out;
}

const HOUR = 3600;
const DAY = 86_400;

type LevelChoice = { table: string; step: number | null };
type RetentionConfig = Pick<Config, 'retainRawHours' | 'retain5mDays' | 'retain1hDays'>;

const RAW: LevelChoice = { table: 'samples', step: null };
const ROLLUP_5M: LevelChoice = { table: 'rollup_5m', step: 300 };
const ROLLUP_1H: LevelChoice = { table: 'rollup_1h', step: HOUR };
const ROLLUP_1D: LevelChoice = { table: 'rollup_1d', step: DAY };

/**
 * The table for a range: about a thousand points at most (ARCHITECTURE §6.5).
 * When a narrow zoom reaches further back than a level's retention window, fall back to a
 * coarser rollup that still holds the period instead of returning an empty chart.
 */
export function tableFor(
  range: number,
  age?: { from: number; now: number; config: RetentionConfig },
): LevelChoice {
  const retained = (keepSec: number) => !age || keepSec === 0 || age.from >= age.now - keepSec;
  if (range <= 3 * HOUR && retained((age?.config.retainRawHours ?? 0) * HOUR)) return RAW;
  if (range <= 3.5 * DAY && retained((age?.config.retain5mDays ?? 0) * DAY)) return ROLLUP_5M;
  if (range <= 42 * DAY && retained((age?.config.retain1hDays ?? 0) * DAY)) return ROLLUP_1H;
  return ROLLUP_1D;
}

// ponytail: a rollup ends at its watermark, so the newest interval of the level (up to 5 min,
// an hour or a day) is missing from long ranges; fill it from the level below if it shows.
export function readData(ctx: Ctx, g: GraphRow, from: number, to: number) {
  const { table, step: rollupStep } = tableFor(to - from, {
    from,
    now: nowSec(ctx.clock),
    config: ctx.config,
  });
  const step = rollupStep ?? g.interval;
  const fields = ctx.db
    .prepare('SELECT id, key FROM series WHERE graph_id = ? ORDER BY position, id')
    .all(g.id) as { id: number; key: string }[];
  const select = ctx.db.prepare(
    table === 'samples'
      ? 'SELECT ts, value AS min, value AS avg, value AS max FROM samples WHERE series_id = ? AND ts >= ? AND ts <= ? ORDER BY ts'
      : `SELECT ts, min, sum / count AS avg, max FROM ${table} WHERE series_id = ? AND ts >= ? AND ts <= ? ORDER BY ts`,
  );
  // A rollup row starts at its interval: the one holding `from` counts too.
  const start = rollupStep ? Math.floor(from / rollupStep) * rollupStep : from;
  return {
    key: g.key,
    step,
    series: fields.map((f) => {
      const rows = select.all(f.id, start, to) as {
        ts: number;
        min: number;
        avg: number;
        max: number;
      }[];
      const points = rows.map((r): Point => [r.ts, r.min, r.avg, r.max]);
      return { field: f.key, points: withGaps(points, step) };
    }),
    alerts: alertBands(ctx, fields, from, to),
  };
}

/**
 * Intervals of a state other than ok that overlap the range, from the history of events: the
 * bands on the chart. to is null while the state lasts.
 */
export function alertBands(
  ctx: Ctx,
  fields: { id: number; key: string }[],
  from: number,
  to: number,
) {
  const select = ctx.db.prepare(
    'SELECT to_state, ts FROM alert_events WHERE series_id = ? AND ts <= ? ORDER BY ts, id',
  );
  const bands: { field: string; state: string; from: number; to: number | null }[] = [];
  for (const f of fields) {
    const events = select.all(f.id, to) as { to_state: string; ts: number }[];
    events.forEach((e, i) => {
      const end = events[i + 1]?.ts ?? null;
      if (e.to_state === 'ok' || (end !== null && end < from)) return;
      bands.push({ field: f.key, state: e.to_state, from: e.ts, to: end });
    });
  }
  return bands;
}
