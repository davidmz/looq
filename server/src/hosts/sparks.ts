// Mini charts of the home screen: CPU, memory and the fullest disk of each host over the last hour,
// in percent, folded by the Hub from the built-in graphs (or plugins that replace them by id).
import { Type } from 'typebox';
import { inScope, type Scope } from '../access.ts';
import type { Ctx } from '../app.ts';
import { type Status, StatusSchema, worst } from '../states/status.ts';

export const SPARK_WINDOW = 3600;
export const SPARK_STEP = 60;

type Row = { ts: number; field: string; value: number };
/** A sample's percent from the values of its fields at one timestamp; null when it cannot be told. */
type Fold = (fields: Map<string, number>) => number | null;

const cpu: Fold = (f) => {
  const idle = f.get('idle');
  return idle === undefined ? null : 100 - idle;
};
const memory: Fold = (f) => {
  const used = f.get('used');
  const available = f.get('available');
  if (used === undefined || available === undefined || used + available <= 0) return null;
  return (100 * used) / (used + available);
};
const disk: Fold = (f) => (f.size === 0 ? null : Math.max(...f.values()));

const METRICS = { cpu: ['cpu', cpu], memory: ['memory', memory], disk: ['df', disk] } as const;
export type Metric = keyof typeof METRICS;

/** Per-sample percents of a graph's rows, averaged into buckets of SPARK_STEP seconds. */
export function fold(rows: Row[], f: Fold): [number, number][] {
  const byTs = new Map<number, Map<string, number>>();
  for (const r of rows) {
    const m = byTs.get(r.ts) ?? new Map<string, number>();
    m.set(r.field, r.value);
    byTs.set(r.ts, m);
  }
  const buckets = new Map<number, { sum: number; n: number }>();
  for (const [ts, fields] of byTs) {
    const v = f(fields);
    if (v === null || !Number.isFinite(v)) continue;
    const t = Math.floor(ts / SPARK_STEP) * SPARK_STEP;
    const b = buckets.get(t) ?? { sum: 0, n: 0 };
    b.sum += v;
    b.n += 1;
    buckets.set(t, b);
  }
  return [...buckets]
    .sort((a, b) => a[0] - b[0])
    .map(([t, b]) => [t, Math.round((b.sum / b.n) * 10) / 10]);
}

export const Spark = Type.Union([
  Type.Object({
    /** [bucket start, percent]; buckets without data are left out. */
    points: Type.Array(Type.Tuple([Type.Integer(), Type.Number()])),
    /** The worst state of the graph's fields. */
    state: StatusSchema,
  }),
  Type.Null(),
]);

export const HostSparks = Type.Object({
  host: Type.String(),
  cpu: Spark,
  memory: Spark,
  disk: Spark,
});

/**
 * The mini charts of a host in the user's scope: null for a graph that is missing, hidden, out of
 * scope or silent for the whole window.
 */
export function hostSparks(ctx: Ctx, hostId: number, scope: Scope, now: number) {
  const graph = ctx.db.prepare(
    'SELECT id, category FROM graphs WHERE host_id = ? AND key = ? AND hidden = 0',
  );
  const rows = ctx.db.prepare(
    `SELECT m.ts, s.key AS field, m.value FROM samples m JOIN series s ON s.id = m.series_id
     WHERE s.graph_id = ? AND m.ts > ?`,
  );
  const states = ctx.db.prepare('SELECT state FROM series WHERE graph_id = ?');
  const out = {} as Record<Metric, { points: [number, number][]; state: Status } | null>;
  for (const [metric, [key, f]] of Object.entries(METRICS) as [
    Metric,
    (typeof METRICS)[Metric],
  ][]) {
    const g = graph.get(hostId, key) as { id: number; category: string } | undefined;
    const points =
      g && inScope(scope, g.category) ? fold(rows.all(g.id, now - SPARK_WINDOW) as Row[], f) : [];
    out[metric] =
      g && points.length > 0
        ? { points, state: worst((states.all(g.id) as { state: string }[]).map((s) => s.state)) }
        : null;
  }
  return out;
}
