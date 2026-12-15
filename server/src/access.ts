// Who sees what (ARCHITECTURE §9.2), checked in one place: routes with config.host or
// config.group get request.hostRow / request.groupRow here, before the body is read. A host or group
// the user cannot see is a 404, not a 403.
import type { FastifyRequest } from 'fastify';
import type { Ctx } from './app.ts';
import { can } from './auth/permissions.ts';
import type { Db } from './db/db.ts';
import { ApiError } from './errors.ts';
import type { GraphRow } from './graphs/graphs.ts';
import type { GroupRow } from './groups/groups.ts';
import type { HostRow } from './hosts/hosts.ts';
import type { UserRow } from './users/users.ts';

/** '*': the whole host; otherwise the categories open to the user. */
export type Scope = '*' | ReadonlySet<string>;

declare module 'fastify' {
  interface FastifyContextConfig {
    /** params.id is a host; 'deleted' also finds hosts in the trash (admins only). */
    host?: true | 'deleted';
    /** params.key is a graph of the host (with host). */
    graph?: true;
    /** params.id is a group. */
    group?: true;
  }
  interface FastifyRequest {
    /** Fastify already has request.host (the Host header). */
    hostRow: HostRow;
    /** The user's scope of request.hostRow. */
    scope: Scope;
    groupRow: GroupRow;
    graphRow: GraphRow;
  }
}

export const inScope = (scope: Scope, category: string) => scope === '*' || scope.has(category);

/** The user's scope of a host, or null when they cannot see it. */
export function hostScope(db: Db, user: UserRow, host: HostRow): Scope | null {
  if (can(user, 'view_all_hosts')) return '*';
  if (
    host.group_id !== null &&
    db
      .prepare('SELECT 1 FROM group_access WHERE user_id = ? AND group_id = ?')
      .get(user.id, host.group_id)
  ) {
    return '*';
  }
  const rows = db
    .prepare('SELECT category FROM host_access WHERE user_id = ? AND host_id = ?')
    .all(user.id, host.id) as { category: string }[];
  if (rows.length === 0) return null;
  if (rows.some((r) => r.category === '*')) return '*';
  return new Set(rows.map((r) => r.category));
}

/**
 * A WHERE condition on hosts h: the hosts the user sees. Parameters: the user id, twice.
 * Admins get a condition that is always true.
 */
export function visibleHosts(user: UserRow): { sql: string; args: number[] } {
  if (can(user, 'view_all_hosts')) return { sql: '1', args: [] };
  return {
    sql: `(h.id IN (SELECT host_id FROM host_access WHERE user_id = ?)
       OR h.group_id IN (SELECT group_id FROM group_access WHERE user_id = ?))`,
    args: [user.id, user.id],
  };
}

const notFound = (what: string) => new ApiError(404, 'not_found', `${what} not found`);

export const resolveAccess = (ctx: Ctx) => async (request: FastifyRequest) => {
  const config = request.routeOptions.config;
  const id = (request.params as { id?: string }).id;
  if (config.host) {
    const withDeleted = config.host === 'deleted' && can(request.user, 'manage_hosts');
    const host = ctx.db
      .prepare(
        `SELECT * FROM hosts WHERE public_id = ? ${withDeleted ? '' : 'AND deleted_at IS NULL'}`,
      )
      .get(id ?? '') as HostRow | undefined;
    const scope = host && hostScope(ctx.db, request.user, host);
    if (!host || !scope) throw notFound('Host');
    request.hostRow = host;
    request.scope = scope;
    if (config.graph)
      request.graphRow = findGraph(ctx, request, (request.params as { key: string }).key);
  }
  if (config.group) {
    const group = ctx.db.prepare('SELECT * FROM groups WHERE public_id = ?').get(id ?? '') as
      | GroupRow
      | undefined;
    if (!group || !groupVisible(ctx.db, request.user, group)) throw notFound('Group');
    request.groupRow = group;
  }
};

/** A group is visible with a grant on it or with access to any of its hosts. */
export function groupVisible(db: Db, user: UserRow, group: GroupRow): boolean {
  if (can(user, 'view_all_hosts')) return true;
  const v = visibleHosts(user);
  return !!db
    .prepare(
      `SELECT 1 FROM groups g WHERE g.id = ? AND (
         EXISTS (SELECT 1 FROM group_access WHERE group_id = g.id AND user_id = ?)
         OR EXISTS (SELECT 1 FROM hosts h WHERE h.group_id = g.id AND h.deleted_at IS NULL AND ${v.sql}))`,
    )
    .get(group.id, user.id, ...v.args);
}

/**
 * A graph of request.hostRow by key. Out of scope, or hidden for a non-admin, is a 404 like a
 * missing graph. Stale and forgotten graphs stay reachable by a direct link.
 */
export function findGraph(ctx: Ctx, request: FastifyRequest, key: string): GraphRow {
  const g = ctx.db
    .prepare('SELECT * FROM graphs WHERE host_id = ? AND key = ?')
    .get(request.hostRow.id, key) as GraphRow | undefined;
  if (
    !g ||
    !inScope(request.scope, g.category) ||
    (g.hidden && !can(request.user, 'manage_hosts'))
  ) {
    throw notFound('Graph');
  }
  return g;
}
