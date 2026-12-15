// The system journal: what the server did on its own or an administrator did (failed
// notifications, backups, VACUUM). Administrators read it at /admin/events.
import { Type } from 'typebox';
import type { Routes } from './app.ts';
import { requirePermission } from './auth/permissions.ts';
import { type Clock, nowSec } from './clock.ts';
import type { Db } from './db/db.ts';

export function logEvent(
  ctx: { db: Db; clock: Clock },
  kind: string,
  actorId: number | null,
  data: Record<string, unknown> = {},
): void {
  ctx.db
    .prepare('INSERT INTO system_events (actor_id, kind, data, created_at) VALUES (?, ?, ?, ?)')
    .run(actorId, kind, JSON.stringify(data), nowSec(ctx.clock));
}

const SystemEvent = Type.Object({
  id: Type.Integer(),
  /** The administrator who did it; null — the server. */
  actorId: Type.Union([Type.Integer(), Type.Null()]),
  kind: Type.String(),
  data: Type.Record(Type.String(), Type.Unknown()),
  createdAt: Type.Integer(),
});

type EventRow = {
  id: number;
  actor_id: number | null;
  kind: string;
  data: string;
  created_at: number;
};

export const systemEventRoutes: Routes = (ctx) => async (app) => {
  app.get(
    '/admin/events',
    {
      schema: {
        tags: ['admin'],
        querystring: Type.Object({
          limit: Type.Integer({ minimum: 1, maximum: 500, default: 100 }),
          offset: Type.Integer({ minimum: 0, default: 0 }),
        }),
        response: { 200: Type.Object({ items: Type.Array(SystemEvent), total: Type.Integer() }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_system');
      const { limit, offset } = request.query;
      const rows = ctx.db
        .prepare('SELECT * FROM system_events ORDER BY id DESC LIMIT ? OFFSET ?')
        .all(limit, offset) as EventRow[];
      const { total } = ctx.db.prepare('SELECT count(*) AS total FROM system_events').get() as {
        total: number;
      };
      return {
        items: rows.map((r) => ({
          id: r.id,
          actorId: r.actor_id,
          kind: r.kind,
          data: JSON.parse(r.data) as Record<string, unknown>,
          createdAt: r.created_at,
        })),
        total,
      };
    },
  );
};
