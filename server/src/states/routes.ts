// What is wrong now and what happened (API.md §7), within the user's scope.
import { Type } from 'typebox';
import { hostScope, inScope, type Scope, visibleHosts } from '../access.ts';
import type { Routes } from '../app.ts';
import { can } from '../auth/permissions.ts';
import { nowSec } from '../clock.ts';
import { ApiError } from '../errors.ts';
import type { HostRow } from '../hosts/hosts.ts';
import { formatCondition, matches } from '../ingest/thresholds.ts';
import { type CurrentSeries, createCurrent } from './current.ts';
import { effective } from './states.ts';
import { StatusSchema } from './status.ts';

const HostRef = Type.Object({ id: Type.String(), name: Type.String() });
const GraphRef = Type.Object({ key: Type.String(), title: Type.String(), category: Type.String() });
/** The graph of an alert: also its unit label and base, so a value can be shown as on the chart. */
const AlertGraph = Type.Object({
  key: Type.String(),
  title: Type.String(),
  category: Type.String(),
  vlabel: Type.String(),
  base: Type.Union([Type.Literal(1000), Type.Literal(1024)]),
});
const FieldRef = Type.Object({ key: Type.String(), label: Type.String() });
const Num = Type.Union([Type.Number(), Type.Null()]);
const Str = Type.Union([Type.String(), Type.Null()]);

const Event = Type.Object({
  id: Type.Integer(),
  ts: Type.Integer(),
  host: HostRef,
  /** null: an event of the host (up, down). */
  graph: Type.Union([GraphRef, Type.Null()]),
  field: Type.Union([FieldRef, Type.Null()]),
  from: Type.String(),
  to: Type.String(),
  value: Num,
  condition: Str,
});

const RANK: Record<string, number> = { critical: 0, warning: 1, unknown: 2 };

type SeriesAlertRow = CurrentSeries & {
  series_id: number;
  host_id: number;
  field: string;
  label: string;
  state: string;
  since: number;
  warning: string;
  critical: string;
  warning_override: string | null;
  critical_override: string | null;
  graph: string;
  title: string;
  category: string;
  vlabel: string;
  base: number;
};

type EventRow = {
  id: number;
  ts: number;
  host_id: number;
  series_id: number | null;
  from_state: string;
  to_state: string;
  value: number | null;
  condition: string | null;
  field: string | null;
  label: string | null;
  graph: string | null;
  title: string | null;
  category: string | null;
};

export const stateRoutes: Routes = (ctx) => async (app) => {
  const current = createCurrent(ctx.db);
  /** Hosts the user sees, not deleted, with their scope. */
  function scopes(user: Parameters<typeof visibleHosts>[0], archived: boolean) {
    const v = visibleHosts(user);
    const rows = ctx.db
      .prepare(
        `SELECT h.* FROM hosts h WHERE h.deleted_at IS NULL ${archived ? '' : 'AND h.archived_at IS NULL'} AND ${v.sql}`,
      )
      .all(...v.args) as HostRow[];
    return new Map(
      rows.map((h) => [h.id, { host: h, scope: hostScope(ctx.db, user, h) as Scope }] as const),
    );
  }
  const ref = (h: HostRow) => ({ id: h.public_id, name: h.name });

  app.get(
    '/alerts',
    {
      schema: {
        tags: ['states'],
        response: {
          200: Type.Object({
            hosts: Type.Array(Type.Object({ host: HostRef, since: Type.Integer() })),
            series: Type.Array(
              Type.Object({
                host: HostRef,
                graph: AlertGraph,
                field: FieldRef,
                state: StatusSchema,
                since: Type.Integer(),
                /**
                 * The latest value and the condition of the state that holds now, so a changed
                 * threshold shows at once; the event that started the state only when no
                 * condition in force matches.
                 */
                value: Num,
                condition: Str,
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      const visible = scopes(request.user, false);
      const down = [...visible.values()]
        .filter(({ host }) => host.state === 'down')
        .map(({ host }) => ({ host: ref(host), since: host.state_since as number }));

      const rows = ctx.db
        .prepare(
          `SELECT s.id AS series_id, s.id, s.graph_id, s.max_spec, g.stack, g.host_id, s.key AS field, s.label, s.state, s.state_since AS since,
             s.warning, s.critical, s.warning_override, s.critical_override,
             g.key AS graph, g.title, g.category, g.vlabel, g.base
           FROM series s JOIN graphs g ON g.id = s.graph_id JOIN hosts h ON h.id = g.host_id
           WHERE s.state != 'ok' AND h.state = 'up' AND g.hidden = 0 AND g.last_seen >= ?
             AND (g.forgotten IS NULL OR g.last_seen > g.forgotten)`,
        )
        .all(nowSec(ctx.clock) - ctx.config.staleDays * 86_400) as SeriesAlertRow[];
      const lastEvent = ctx.db.prepare(
        'SELECT value, condition FROM alert_events WHERE series_id = ? ORDER BY id DESC LIMIT 1',
      );
      const series = rows
        .filter((r) => {
          const v = visible.get(r.host_id);
          if (!v || !inScope(v.scope, r.category)) return false;
          // A series without conditions is shown on its graph, not as an alert (§8.5).
          const e = effective(r);
          return e.warning.length + e.critical.length > 0;
        })
        .map((r) => {
          const e = lastEvent.get(r.series_id) as
            | { value: number | null; condition: string | null }
            | undefined;
          const now = current(r);
          const level = r.state === 'warning' || r.state === 'critical' ? r.state : null;
          const hit =
            level && now.value !== null
              ? effective(r)[level].find((c) => matches(c, now.value as number, now.max))
              : undefined;
          return {
            host: ref((visible.get(r.host_id) as { host: HostRow }).host),
            graph: {
              key: r.graph,
              title: r.title,
              category: r.category,
              vlabel: r.vlabel,
              base: r.base as 1000 | 1024,
            },
            field: { key: r.field, label: r.label },
            state: r.state as 'warning',
            since: r.since,
            value: hit ? now.value : (e?.value ?? null),
            condition: hit ? formatCondition(hit) : (e?.condition ?? null),
          };
        })
        .sort((a, b) => (RANK[a.state] ?? 3) - (RANK[b.state] ?? 3) || b.since - a.since);
      return { hosts: down, series };
    },
  );

  app.get(
    '/events',
    {
      schema: {
        tags: ['states'],
        querystring: Type.Object({
          /** A host's public id. */
          host: Type.Optional(Type.String({ maxLength: 20 })),
          from: Type.Optional(Type.Integer({ minimum: 0 })),
          to: Type.Optional(Type.Integer({ minimum: 0 })),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })),
        }),
        response: { 200: Type.Object({ items: Type.Array(Event), total: Type.Integer() }) },
      },
    },
    async (request) => {
      const { host, from = 0, to = nowSec(ctx.clock), limit = 50, offset = 0 } = request.query;
      const visible = scopes(request.user, true);
      let hostId: number | undefined;
      if (host !== undefined) {
        hostId = [...visible.values()].find((v) => v.host.public_id === host)?.host.id;
        if (hostId === undefined) throw new ApiError(404, 'not_found', 'Host not found');
      }
      // Scope is checked in SQL like in findGraph: events of a graph outside the user's
      // categories, or hidden (for non-managers), are not theirs; a host's own events are.
      const v = visibleHosts(request.user);
      const where = ['h.deleted_at IS NULL', v.sql, 'e.ts >= ?', 'e.ts <= ?'];
      const args: number[] = [...v.args, from, to];
      if (!can(request.user, 'view_all_hosts')) {
        where.push(`(g.id IS NULL OR h.group_id IN (SELECT group_id FROM group_access WHERE user_id = ?)
          OR EXISTS (SELECT 1 FROM host_access a WHERE a.user_id = ? AND a.host_id = h.id
            AND a.category IN ('*', g.category)))`);
        args.push(request.user.id, request.user.id);
      }
      if (!can(request.user, 'manage_hosts')) where.push('(g.id IS NULL OR g.hidden = 0)');
      if (hostId !== undefined) {
        where.push('e.host_id = ?');
        args.push(hostId);
      }
      const fromSql = `FROM alert_events e JOIN hosts h ON h.id = e.host_id
        LEFT JOIN series s ON s.id = e.series_id LEFT JOIN graphs g ON g.id = s.graph_id
        WHERE ${where.join(' AND ')}`;
      const total = (
        ctx.db.prepare(`SELECT count(*) AS n ${fromSql}`).get(...args) as { n: number }
      ).n;
      const rows = ctx.db
        .prepare(
          `SELECT e.*, s.key AS field, s.label, g.key AS graph, g.title, g.category ${fromSql}
           ORDER BY e.ts DESC, e.id DESC LIMIT ? OFFSET ?`,
        )
        .all(...args, limit, offset) as EventRow[];
      const items = rows.map((e) => ({
        id: e.id,
        ts: e.ts,
        host: ref((visible.get(e.host_id) as { host: HostRow }).host),
        graph:
          e.graph === null
            ? null
            : { key: e.graph, title: e.title as string, category: e.category as string },
        field: e.field === null ? null : { key: e.field, label: e.label as string },
        from: e.from_state,
        to: e.to_state,
        value: e.value,
        condition: e.condition,
      }));
      return { items, total };
    },
  );
};
