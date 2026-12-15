// Graphs and their fields as the UI reads them, within the user's scope.
import { Type } from 'typebox';
import { inScope, type Scope } from '../access.ts';
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import { StatusSchema, worst } from '../states/status.ts';

export type GraphRow = {
  id: number;
  host_id: number;
  key: string;
  plugin: string;
  title: string;
  vlabel: string;
  category: string;
  interval: number;
  base: number;
  stack: number;
  last_seen: number;
  hidden: number;
  forgotten: number | null;
};

export type SeriesRow = {
  id: number;
  graph_id: number;
  key: string;
  label: string;
  type: string;
  position: number;
  warning: string;
  critical: string;
  max_spec: string | null;
  warning_override: string | null;
  critical_override: string | null;
  last_seen: number;
  state: string;
  state_since: number;
  version: number;
};

const Conditions = Type.Array(Type.String());
const Source = Type.Union([Type.Literal('plugin'), Type.Literal('override')]);

export const Field = Type.Object({
  key: Type.String(),
  label: Type.String(),
  type: Type.Union([Type.Literal('GAUGE'), Type.Literal('COUNTER')]),
  /** Conditions in force: the override if set, otherwise the plugin's. */
  warning: Conditions,
  critical: Conditions,
  warningSource: Source,
  criticalSource: Source,
  /** What the plugin sends, to show next to an override and to return to. */
  pluginWarning: Conditions,
  pluginCritical: Conditions,
  /** `<f>.max` from the plugin: a number or a field id; null with a stacked graph means the stack total. */
  max: Type.Union([Type.String(), Type.Null()]),
  /** The latest stored value: a rate per second for COUNTER. */
  last: Type.Union([Type.Object({ ts: Type.Integer(), value: Type.Number() }), Type.Null()]),
  /** ok | warning | critical | unknown (ARCHITECTURE §8.1). */
  state: StatusSchema,
  stateSince: Type.Integer(),
  version: Type.Integer(),
});

export const Graph = Type.Object({
  key: Type.String(),
  title: Type.String(),
  vlabel: Type.String(),
  category: Type.String(),
  /** Plugin period, seconds. */
  interval: Type.Integer(),
  base: Type.Union([Type.Literal(1000), Type.Literal(1024)]),
  stack: Type.Boolean(),
  /** Hidden by an admin; only admins get hidden graphs. */
  hidden: Type.Boolean(),
  lastSeen: Type.Integer(),
  /** The worst state of its fields. */
  status: StatusSchema,
  fields: Type.Array(Field),
});

export const toField = (ctx: Ctx, s: SeriesRow) => {
  const last = ctx.db
    .prepare('SELECT ts, value FROM samples WHERE series_id = ? ORDER BY ts DESC LIMIT 1')
    .get(s.id) as { ts: number; value: number } | undefined;
  const plugin = { warning: JSON.parse(s.warning), critical: JSON.parse(s.critical) };
  return {
    key: s.key,
    label: s.label,
    type: s.type as 'GAUGE' | 'COUNTER',
    warning: s.warning_override === null ? plugin.warning : JSON.parse(s.warning_override),
    critical: s.critical_override === null ? plugin.critical : JSON.parse(s.critical_override),
    warningSource: s.warning_override === null ? ('plugin' as const) : ('override' as const),
    criticalSource: s.critical_override === null ? ('plugin' as const) : ('override' as const),
    pluginWarning: plugin.warning,
    pluginCritical: plugin.critical,
    max: s.max_spec,
    last: last ? { ts: last.ts, value: last.value } : null,
    state: s.state as 'ok' | 'warning' | 'critical' | 'unknown',
    stateSince: s.state_since,
    version: s.version,
  };
};

export const toGraph = (ctx: Ctx, g: GraphRow) => {
  const fields = (
    ctx.db
      .prepare('SELECT * FROM series WHERE graph_id = ? ORDER BY position, id')
      .all(g.id) as SeriesRow[]
  ).map((s) => toField(ctx, s));
  // Graph is 'unknown' only when ALL series are unknown (agent stopped sending this graph).
  // If at least one series has data, use worst() to find the most severe state.
  const states = fields.map((f) => f.state);
  const allUnknown = states.length > 0 && states.every((s) => s === 'unknown');
  const status = allUnknown ? 'unknown' : worst(states.filter((s) => s !== 'unknown'));
  return {
    key: g.key,
    title: g.title,
    vlabel: g.vlabel,
    category: g.category,
    interval: g.interval,
    base: g.base as 1000 | 1024,
    stack: !!g.stack,
    hidden: !!g.hidden,
    lastSeen: g.last_seen,
    status,
    fields,
  };
};

/**
 * Graphs of a host the user sees: in scope, not forgotten, not stale; hidden ones only with
 * withHidden (admins). Ordered by category and key.
 */
export function visibleGraphs(
  ctx: Ctx,
  hostId: number,
  scope: Scope,
  withHidden: boolean,
): GraphRow[] {
  const staleBefore = nowSec(ctx.clock) - ctx.config.staleDays * 86_400;
  const rows = ctx.db
    .prepare(
      `SELECT * FROM graphs WHERE host_id = ? AND last_seen >= ?
       AND (forgotten IS NULL OR last_seen > forgotten) ${withHidden ? '' : 'AND hidden = 0'}
       ORDER BY category, key`,
    )
    .all(hostId, staleBefore) as GraphRow[];
  return rows.filter((g) => inScope(scope, g.category));
}
