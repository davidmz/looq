import { Type } from 'typebox';
import { findGraph, inScope } from '../access.ts';
import type { Routes } from '../app.ts';
import { requirePermission } from '../auth/permissions.ts';
import { nowSec } from '../clock.ts';
import { tx } from '../db/db.ts';
import { ApiError } from '../errors.ts';
import { formatCondition, isPercent, parseCondition } from '../ingest/thresholds.ts';
import { Body, NoContent } from '../schema.ts';
import { checkVersion, expectedVersion, IfMatch, setEtag } from '../versions.ts';
import { readData } from './data.ts';
import {
  Field,
  Graph,
  type GraphRow,
  type SeriesRow,
  toField,
  toGraph,
  visibleGraphs,
} from './graphs.ts';

const HostId = Type.String({ maxLength: 20 });
const Key = Type.String({ maxLength: 200 });
const GraphParams = Type.Object({ id: HostId, key: Key });
const FieldParams = Type.Object({ id: HostId, key: Key, field: Key });

/** null returns to the plugin's conditions; [] overrides them with none. */
const Override = Type.Union([
  Type.Null(),
  Type.Array(Type.String({ maxLength: 50 }), { maxItems: 20 }),
]);

/**
 * Normalized conditions as stored, or a 400 naming the ones that do not parse, or are in % where
 * the field has no maximum (`maxKnown`) to be a share of.
 */
function conditions(
  list: string[] | null | undefined,
  path: string,
  maxKnown: boolean,
): string | null | undefined {
  if (list === undefined || list === null) return list;
  const parsed = list.map((raw) => ({ raw, c: parseCondition(raw) }));
  const bad = parsed.filter((p) => !p.c);
  const fail = (message: string): never => {
    throw new ApiError(400, 'validation_failed', message, [{ path, message }]);
  };
  if (bad.length > 0)
    fail(`Not a condition like >80, >80% or >85Gi: ${bad.map((b) => b.raw).join(', ')}`);
  const percent = parsed.filter((p) => !maxKnown && isPercent(p.c as NonNullable<typeof p.c>));
  if (percent.length > 0)
    fail(
      `No maximum is known for this field, so ${percent.map((p) => p.raw).join(', ')} cannot be a share of it: the plugin gives no max and the graph is not stacked`,
    );
  return JSON.stringify(parsed.map((p) => formatCondition(p.c as NonNullable<typeof p.c>)));
}

export const graphRoutes: Routes = (ctx) => async (app) => {
  const config = { host: true as const, graph: true as const };

  app.get(
    '/hosts/:id/graphs/:key',
    { config, schema: { tags: ['graphs'], params: GraphParams, response: { 200: Graph } } },
    async (request) => toGraph(ctx, request.graphRow),
  );

  app.patch(
    '/hosts/:id/graphs/:key',
    {
      config,
      schema: {
        tags: ['graphs'],
        params: GraphParams,
        body: Body({ hidden: Type.Boolean() }),
        response: { 200: Graph },
      },
    },
    async (request) => {
      const g = request.graphRow;
      requirePermission(request.user, 'manage_hosts');
      ctx.states.invalidate();
      ctx.db
        .prepare('UPDATE graphs SET hidden = ? WHERE id = ?')
        .run(request.body.hidden ? 1 : 0, g.id);
      return toGraph(ctx, { ...g, hidden: request.body.hidden ? 1 : 0 });
    },
  );

  app.post(
    '/hosts/:id/graphs/:key/forget',
    { config, schema: { tags: ['graphs'], params: GraphParams, response: NoContent } },
    async (request, reply) => {
      const g = request.graphRow;
      requirePermission(request.user, 'manage_hosts');
      // ponytail: last_seen moves in steps of a minute, so the graph comes back within a minute
      // of the next sample, not with the very first one.
      ctx.db.prepare('UPDATE graphs SET forgotten = last_seen WHERE id = ?').run(g.id);
      return reply.status(204).send(null);
    },
  );

  app.patch(
    '/hosts/:id/graphs/:key/fields/:field',
    {
      config,
      schema: {
        tags: ['graphs'],
        params: FieldParams,
        headers: IfMatch,
        body: Body({ warning: Type.Optional(Override), critical: Type.Optional(Override) }),
        response: { 200: Field },
      },
    },
    async (request, reply) => {
      const g = request.graphRow;
      requirePermission(request.user, 'manage_hosts');
      const expected = expectedVersion(request);
      const updated = tx(ctx.db, () => {
        const s = ctx.db
          .prepare('SELECT * FROM series WHERE graph_id = ? AND key = ?')
          .get(g.id, request.params.field) as SeriesRow | undefined;
        if (!s) throw new ApiError(404, 'not_found', 'Field not found');
        checkVersion(s.version, expected, () => toField(ctx, s));
        const maxKnown = s.max_spec !== null || !!g.stack;
        const warning = conditions(request.body.warning, '/warning', maxKnown);
        const critical = conditions(request.body.critical, '/critical', maxKnown);
        ctx.db
          .prepare(
            'UPDATE series SET warning_override = ?, critical_override = ?, version = version + 1 WHERE id = ?',
          )
          .run(
            warning === undefined ? s.warning_override : warning,
            critical === undefined ? s.critical_override : critical,
            s.id,
          );
        ctx.states.invalidate();
        ctx.states.rejudge(s.id);
        return ctx.db.prepare('SELECT * FROM series WHERE id = ?').get(s.id) as SeriesRow;
      });
      setEtag(reply, updated.version);
      return toField(ctx, updated);
    },
  );

  app.get(
    '/hosts/:id/data',
    {
      config: { host: true },
      schema: {
        tags: ['graphs'],
        params: Type.Object({ id: HostId }),
        querystring: Type.Object({
          /** Exactly one of category and graph. */
          category: Type.Optional(Key),
          graph: Type.Optional(Key),
          /** Unix seconds; to defaults to now, from to three hours before to. */
          from: Type.Optional(Type.Integer({ minimum: 0 })),
          to: Type.Optional(Type.Integer({ minimum: 0 })),
        }),
        response: {
          200: Type.Object({
            graphs: Type.Array(
              Type.Object({
                key: Type.String(),
                /** Seconds between points of this resolution. */
                step: Type.Integer(),
                series: Type.Array(
                  Type.Object({
                    field: Type.String(),
                    /** [ts, min, avg, max]; a point of nulls marks a gap. */
                    points: Type.Array(Type.Array(Type.Union([Type.Number(), Type.Null()]))),
                  }),
                ),
                alerts: Type.Array(
                  Type.Object({
                    field: Type.String(),
                    state: Type.String(),
                    from: Type.Integer(),
                    to: Type.Union([Type.Integer(), Type.Null()]),
                  }),
                ),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      const { category, graph } = request.query;
      if ((category === undefined) === (graph === undefined)) {
        throw new ApiError(400, 'validation_failed', 'Give exactly one of category and graph');
      }
      const to = request.query.to ?? nowSec(ctx.clock);
      const from = request.query.from ?? to - 3 * 3600;
      if (from >= to) throw new ApiError(400, 'validation_failed', 'from must be before to');

      let graphs: GraphRow[];
      if (graph !== undefined) {
        graphs = [findGraph(ctx, request, graph)];
      } else {
        if (!inScope(request.scope, category as string)) {
          throw new ApiError(404, 'not_found', 'Category not found');
        }
        graphs = visibleGraphs(ctx, request.hostRow.id, request.scope, false).filter(
          (g) => g.category === category,
        );
      }
      return { graphs: graphs.map((g) => readData(ctx, g, from, to)) };
    },
  );
};
