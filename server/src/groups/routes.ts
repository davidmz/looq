import { Type } from 'typebox';
import { visibleHosts } from '../access.ts';
import { GroupGrant, grantee, groupGrants } from '../access-routes.ts';
import type { Routes } from '../app.ts';
import { can, requirePermission } from '../auth/permissions.ts';
import { tx } from '../db/db.ts';
import { ApiError } from '../errors.ts';
import { insertWithPublicId } from '../hosts/hosts.ts';
import { Body, NoContent } from '../schema.ts';
import type { UserRow } from '../users/users.ts';
import { checkVersion, expectedVersion, IfMatch, setEtag } from '../versions.ts';
import { Group, type GroupRow, toGroup } from './groups.ts';

const GroupName = Type.String({ minLength: 1, maxLength: 100 });
const Params = Type.Object({ id: Type.String({ maxLength: 20 }) });
const UserParams = Type.Object({ id: Type.String({ maxLength: 20 }), userId: Type.Integer() });

function trimmedName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new ApiError(400, 'validation_failed', 'The name cannot be empty');
  return trimmed;
}

export const groupRoutes: Routes = (ctx) => async (app) => {
  const getGroup = (id: number) =>
    ctx.db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as GroupRow;

  /** Hosts of the group the user sees, not deleted. */
  const hostCount = (user: UserRow, groupId: number) => {
    const v = visibleHosts(user);
    const row = ctx.db
      .prepare(
        `SELECT count(*) AS n FROM hosts h WHERE h.group_id = ? AND h.deleted_at IS NULL AND ${v.sql}`,
      )
      .get(groupId, ...v.args) as { n: number };
    return row.n;
  };

  app.get(
    '/groups',
    {
      schema: {
        tags: ['groups'],
        response: { 200: Type.Object({ items: Type.Array(Group), total: Type.Integer() }) },
      },
    },
    async (request) => {
      const user = request.user;
      const v = visibleHosts(user);
      const rows = (
        can(user, 'view_all_hosts')
          ? ctx.db.prepare('SELECT * FROM groups ORDER BY position, name, id').all()
          : ctx.db
              .prepare(
                `SELECT g.* FROM groups g WHERE
                   g.id IN (SELECT group_id FROM group_access WHERE user_id = ?)
                   OR EXISTS (SELECT 1 FROM hosts h WHERE h.group_id = g.id AND h.deleted_at IS NULL AND ${v.sql})
                 ORDER BY position, name, id`,
              )
              .all(user.id, ...v.args)
      ) as GroupRow[];
      const items = rows.map((g) => toGroup(g, hostCount(user, g.id)));
      return { items, total: items.length };
    },
  );

  app.post(
    '/groups',
    {
      schema: {
        tags: ['groups'],
        body: Body({ name: GroupName }),
        response: { 201: Group },
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      const name = trimmedName(request.body.name);
      const row = insertWithPublicId(ctx.db, (id) => {
        const r = ctx.db
          .prepare(
            `INSERT INTO groups (public_id, name, position)
             VALUES (?, ?, (SELECT coalesce(max(position), -1) + 1 FROM groups))
             ON CONFLICT (public_id) DO NOTHING RETURNING id`,
          )
          .get(id, name) as { id: number } | undefined;
        return r?.id;
      });
      return reply.status(201).send(toGroup(getGroup(row.id), 0));
    },
  );

  app.patch(
    '/groups/:id',
    {
      config: { group: true },
      schema: {
        tags: ['groups'],
        params: Params,
        headers: IfMatch,
        body: Body({
          name: Type.Optional(GroupName),
          position: Type.Optional(Type.Integer({ minimum: 0 })),
        }),
        response: { 200: Group },
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      const expected = expectedVersion(request);
      const { name, position } = request.body;
      const updated = tx(ctx.db, () => {
        const group = getGroup(request.groupRow.id);
        checkVersion(group.version, expected, () =>
          toGroup(group, hostCount(request.user, group.id)),
        );
        ctx.db
          .prepare('UPDATE groups SET name = ?, position = ?, version = version + 1 WHERE id = ?')
          .run(
            name === undefined ? group.name : trimmedName(name),
            position ?? group.position,
            group.id,
          );
        return getGroup(group.id);
      });
      setEtag(reply, updated.version);
      return toGroup(updated, hostCount(request.user, updated.id));
    },
  );

  app.delete(
    '/groups/:id',
    { config: { group: true }, schema: { tags: ['groups'], params: Params, response: NoContent } },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      // Hosts stay and move to "no group"; grants on the group go with it (foreign keys).
      ctx.db.prepare('DELETE FROM groups WHERE id = ?').run(request.groupRow.id);
      return reply.status(204).send(null);
    },
  );

  app.get(
    '/groups/:id/access',
    {
      config: { group: true },
      schema: {
        tags: ['groups'],
        params: Params,
        response: { 200: Type.Object({ items: Type.Array(GroupGrant) }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_hosts');
      return groupGrants(ctx, request.groupRow.id);
    },
  );

  app.put(
    '/groups/:id/access/:userId',
    {
      config: { group: true },
      schema: {
        tags: ['groups'],
        params: UserParams,
        response: { 200: Type.Object({ items: Type.Array(GroupGrant) }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_hosts');
      const user = grantee(ctx, request.params.userId);
      ctx.db
        .prepare('INSERT OR IGNORE INTO group_access (user_id, group_id) VALUES (?, ?)')
        .run(user.id, request.groupRow.id);
      return groupGrants(ctx, request.groupRow.id);
    },
  );

  app.delete(
    '/groups/:id/access/:userId',
    {
      config: { group: true },
      schema: { tags: ['groups'], params: UserParams, response: NoContent },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      ctx.db
        .prepare('DELETE FROM group_access WHERE user_id = ? AND group_id = ?')
        .run(request.params.userId, request.groupRow.id);
      return reply.status(204).send(null);
    },
  );
};
