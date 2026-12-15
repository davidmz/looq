// The color of a field, graph, category or host: the worst state in the user's scope (§8.1, §9.2).
import { Type } from 'typebox';
import { inScope, type Scope } from '../access.ts';
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';

export type Status = 'ok' | 'unknown' | 'warning' | 'critical' | 'down';

export const StatusSchema = Type.Union([
  Type.Literal('ok'),
  Type.Literal('unknown'),
  Type.Literal('warning'),
  Type.Literal('critical'),
  Type.Literal('down'),
]);

const RANK: Record<Status, number> = { ok: 0, unknown: 1, warning: 2, critical: 3, down: 4 };

export function worst(states: Iterable<string>): Status {
  let w: Status = 'ok';
  for (const s of states) if (RANK[s as Status] > RANK[w]) w = s as Status;
  return w;
}

/**
 * A host's status for a scope: down when it is down, otherwise the worst visible graph or report
 * state. Null until the first packet.
 */
export function hostStatus(
  ctx: Ctx,
  host: { id: number; state: string | null; archived_at: number | null },
  scope: Scope,
): Status | null {
  if (host.state === null || host.archived_at !== null) return null;
  if (host.state === 'down') return 'down';

  // A graph is 'unknown' only when all its series are unknown, as in graphs.ts toGraph().
  const graphRows = ctx.db
    .prepare(
      `SELECT g.id, g.category, s.state FROM series s JOIN graphs g ON g.id = s.graph_id
       WHERE g.host_id = ? AND g.hidden = 0 AND g.last_seen >= ?
       AND (g.forgotten IS NULL OR g.last_seen > g.forgotten)`,
    )
    .all(host.id, nowSec(ctx.clock) - ctx.config.staleDays * 86_400) as {
    id: number;
    category: string;
    state: string;
  }[];

  // Each graph once: its category and the states of its series.
  const graphs = new Map<number, { category: string; states: string[] }>();
  for (const row of graphRows) {
    const g = graphs.get(row.id);
    if (g) g.states.push(row.state);
    else graphs.set(row.id, { category: row.category, states: [row.state] });
  }

  const statuses: Status[] = [];
  for (const { category, states } of graphs.values()) {
    if (!inScope(scope, category)) continue;
    const known = states.filter((s) => s !== 'unknown');
    statuses.push(known.length === 0 ? 'unknown' : worst(known));
  }

  const reportRows = ctx.db
    .prepare('SELECT category, state FROM reports WHERE host_id = ?')
    .all(host.id) as { category: string; state: string }[];
  for (const r of reportRows) {
    if (inScope(scope, r.category)) statuses.push(r.state as Status);
  }

  return worst(statuses);
}
