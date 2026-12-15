import { Type } from 'typebox';
import { hostScope, type Scope, visibleHosts } from '../access.ts';
import {
  Categories,
  grantee,
  HostGrant,
  hostGrants,
  normalizeCategories,
} from '../access-routes.ts';
import type { Ctx, Routes } from '../app.ts';
import { hashToken, newToken } from '../auth/crypto.ts';
import { can, requirePermission } from '../auth/permissions.ts';
import { nowSec } from '../clock.ts';
import { tx } from '../db/db.ts';
import { ApiError } from '../errors.ts';
import { Graph, toGraph, visibleGraphs } from '../graphs/graphs.ts';
import { purgeDue } from '../maintenance/trash.ts';
import { ReportSnapshot, reportState, visibleReports } from '../reports/reports.ts';
import { Body, NoContent } from '../schema.ts';
import { hostStatus, StatusSchema, worst } from '../states/status.ts';
import { checkVersion, expectedVersion, IfMatch, setEtag } from '../versions.ts';
import { createEnrollCode } from './enroll.ts';
import { createHost, getHost, Host, type HostRow, normalizeIp, toHost } from './hosts.ts';
import { HostSparks, hostSparks } from './sparks.ts';

const HostName = Type.String({ minLength: 1, maxLength: 100 });
// Null first: with type coercion on, a null would otherwise become "" for the string branch.
const GroupId = Type.Union([Type.Null(), Type.String({ maxLength: 20 })]);
const IpOverride = Type.Union([Type.Null(), Type.String({ maxLength: 64 })]);
const Params = Type.Object({ id: Type.String({ maxLength: 20 }) });
const UserParams = Type.Object({ id: Type.String({ maxLength: 20 }), userId: Type.Integer() });

const HostDetails = Type.Intersect([
  Host,
  Type.Object({
    /** Warnings of the last packet that had any (admins only; null otherwise). */
    ingestWarnings: Type.Union([
      Type.Object({
        at: Type.Integer(),
        items: Type.Array(Type.Object({ line: Type.Integer(), message: Type.String() })),
      }),
      Type.Null(),
    ]),
    /** Categories in the user's scope with their graphs and reports. */
    categories: Type.Array(
      Type.Object({
        key: Type.String(),
        status: StatusSchema,
        graphs: Type.Array(Graph),
        reports: Type.Array(ReportSnapshot),
      }),
    ),
  }),
]);

function trimmedName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new ApiError(400, 'validation_failed', 'The name cannot be empty');
  return trimmed;
}

/** Validates an optional manual IP override; null or blank clears it. */
function parsedIpOverride(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) return raw;
  if (!raw.trim()) return null;
  const ip = normalizeIp(raw);
  if (!ip) {
    throw new ApiError(400, 'invalid_ip', 'Expected a valid IPv4 or IPv6 address', [
      { path: '/ipOverride', message: 'Expected a valid IPv4 or IPv6 address' },
    ]);
  }
  return ip;
}

/** Internal id of a group by its public id; null stays null. */
function groupRowId(ctx: Ctx, groupId: string | null | undefined): number | null | undefined {
  if (groupId === undefined || groupId === null) return groupId;
  const row = ctx.db.prepare('SELECT id FROM groups WHERE public_id = ?').get(groupId) as
    | { id: number }
    | undefined;
  if (!row) throw new ApiError(400, 'unknown_group', 'No such group');
  return row.id;
}

export const hostRoutes: Routes = (ctx) => async (app) => {
  const reply200 = (host: HostRow, scope: Scope = '*') =>
    toHost(
      ctx.db,
      host,
      hostStatus(ctx, host, scope),
      ctx.geoip.countryOf(host.ip_override, host.ip),
    );

  app.get(
    '/hosts',
    {
      schema: {
        tags: ['hosts'],
        querystring: Type.Object({
          archived: Type.Optional(Type.Boolean()),
          deleted: Type.Optional(Type.Boolean()),
        }),
        response: { 200: Type.Object({ items: Type.Array(Host), total: Type.Integer() }) },
      },
    },
    async (request) => {
      const { archived = false, deleted = false } = request.query;
      if (deleted) requirePermission(request.user, 'manage_hosts');
      const v = visibleHosts(request.user);
      const state = deleted
        ? 'h.deleted_at IS NOT NULL'
        : `h.deleted_at IS NULL AND h.archived_at IS ${archived ? 'NOT NULL' : 'NULL'}`;
      const rows = ctx.db
        .prepare(
          `SELECT h.* FROM hosts h WHERE ${state} AND ${v.sql} ORDER BY h.position, h.name, h.id`,
        )
        .all(...v.args) as HostRow[];
      const items = rows.map((h) => reply200(h, hostScope(ctx.db, request.user, h) ?? '*'));
      return { items, total: items.length };
    },
  );

  // Mini charts for the home screen: one request for all hosts (ARCHITECTURE §1).
  app.get(
    '/hosts/sparks',
    {
      schema: {
        tags: ['hosts'],
        response: { 200: Type.Object({ items: Type.Array(HostSparks) }) },
      },
    },
    async (request) => {
      const v = visibleHosts(request.user);
      const rows = ctx.db
        .prepare(
          `SELECT h.* FROM hosts h WHERE h.deleted_at IS NULL AND h.archived_at IS NULL AND ${v.sql} ORDER BY h.id`,
        )
        .all(...v.args) as HostRow[];
      const now = nowSec(ctx.clock);
      return {
        items: rows.map((h) => ({
          host: h.public_id,
          ...hostSparks(ctx, h.id, hostScope(ctx.db, request.user, h) ?? '*', now),
        })),
      };
    },
  );

  app.put(
    '/hosts/order',
    {
      schema: {
        tags: ['hosts'],
        body: Body({
          ids: Type.Array(Type.String({ minLength: 1, maxLength: 20 }), {
            minItems: 1,
            maxItems: 500,
          }),
        }),
        response: { 204: NoContent },
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      const { ids } = request.body;
      if (new Set(ids).size !== ids.length) {
        throw new ApiError(400, 'duplicate_host', 'Host IDs must be unique');
      }
      tx(ctx.db, () => {
        const placeholders = ids.map(() => '?').join(', ');
        const rows = ctx.db
          .prepare(
            `SELECT id, public_id, group_id FROM hosts
             WHERE public_id IN (${placeholders}) AND deleted_at IS NULL AND archived_at IS NULL`,
          )
          .all(...ids) as Array<{ id: number; public_id: string; group_id: number | null }>;
        if (rows.length !== ids.length) {
          throw new ApiError(400, 'unknown_host', 'One or more hosts were not found');
        }
        const firstGroup = rows[0]?.group_id ?? null;
        if (rows.some((r) => r.group_id !== firstGroup)) {
          throw new ApiError(400, 'mixed_groups', 'All hosts must belong to the same group');
        }
        const byPublicId = new Map(rows.map((r) => [r.public_id, r.id]));
        const update = ctx.db.prepare('UPDATE hosts SET position = ? WHERE id = ?');
        for (const [pos, publicId] of ids.entries()) {
          update.run(pos, byPublicId.get(publicId) as number);
        }
      });
      return reply.status(204).send();
    },
  );

  app.post(
    '/hosts',
    {
      schema: {
        tags: ['hosts'],
        body: Body({ name: HostName, groupId: Type.Optional(GroupId) }),
        response: {
          201: Type.Object({
            host: Host,
            /** The agent token; shown only here. */
            token: Type.String(),
          }),
        },
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      const name = trimmedName(request.body.name);
      const host = tx(ctx.db, () =>
        createHost(ctx.db, name, nowSec(ctx.clock), groupRowId(ctx, request.body.groupId) ?? null),
      );
      return reply
        .status(201)
        .send({ host: reply200(getHost(ctx.db, host.id)), token: host.token });
    },
  );

  app.get(
    '/hosts/:id',
    {
      config: { host: true },
      schema: { tags: ['hosts'], params: Params, response: { 200: HostDetails } },
    },
    async (request, reply) => {
      setEtag(reply, request.hostRow.version);
      const admin = can(request.user, 'manage_hosts');
      const hostId = request.hostRow.id;
      const graphs = Map.groupBy(
        visibleGraphs(ctx, hostId, request.scope, admin).map((g) => toGraph(ctx, g)),
        (g) => g.category,
      );
      const reports = Map.groupBy(visibleReports(ctx, hostId, request.scope), (r) => r.category);
      const keys = [...new Set([...graphs.keys(), ...reports.keys()])].sort();
      return {
        ...reply200(request.hostRow, request.scope),
        ingestWarnings: admin ? ctx.ingest.warningsOf(request.hostRow.id) : null,
        categories: keys.map((key) => {
          const g = graphs.get(key) ?? [];
          const r = reports.get(key) ?? [];
          return {
            key,
            status: worst([
              ...g.filter((item) => !item.hidden).map((item) => item.status),
              ...r.map(reportState),
            ]),
            graphs: g,
            reports: r,
          };
        }),
      };
    },
  );

  app.patch(
    '/hosts/:id',
    {
      config: { host: true },
      schema: {
        tags: ['hosts'],
        params: Params,
        headers: IfMatch,
        body: Body({
          name: Type.Optional(HostName),
          groupId: Type.Optional(GroupId),
          archived: Type.Optional(Type.Boolean()),
          mayBeOff: Type.Optional(Type.Boolean()),
          ipOverride: Type.Optional(IpOverride),
        }),
        response: { 200: Host },
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      const expected = expectedVersion(request);
      const { name, groupId, archived, mayBeOff, ipOverride } = request.body;
      const updated = tx(ctx.db, () => {
        const host = getHost(ctx.db, request.hostRow.id);
        checkVersion(host.version, expected, () => reply200(host));
        const group = groupRowId(ctx, groupId);
        const nextIpOverride = parsedIpOverride(ipOverride);
        const archivedAt =
          archived === undefined
            ? host.archived_at
            : archived
              ? (host.archived_at ?? nowSec(ctx.clock))
              : null;
        ctx.db
          .prepare(
            'UPDATE hosts SET name = ?, group_id = ?, archived_at = ?, may_be_off = ?, ip_override = ?, version = version + 1 WHERE id = ?',
          )
          .run(
            name === undefined ? host.name : trimmedName(name),
            group === undefined ? host.group_id : group,
            archivedAt,
            mayBeOff === undefined ? host.may_be_off : Number(mayBeOff),
            nextIpOverride === undefined ? host.ip_override : nextIpOverride,
            host.id,
          );
        ctx.states.invalidate();
        return getHost(ctx.db, host.id);
      });
      setEtag(reply, updated.version);
      return reply200(updated);
    },
  );

  app.post(
    '/hosts/:id/token',
    {
      config: { host: true },
      schema: {
        tags: ['hosts'],
        params: Params,
        response: { 200: Type.Object({ token: Type.String() }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_hosts');
      const token = newToken();
      ctx.db
        .prepare('UPDATE hosts SET token_hash = ?, version = version + 1 WHERE id = ?')
        .run(hashToken(token), request.hostRow.id);
      // The old token stops working at once (ARCHITECTURE §2).
      ctx.ingest.drop(request.hostRow.id);
      return { token };
    },
  );

  // A command for installing the agent: the code in it is spent once and yields a fresh token.
  app.post(
    '/hosts/:id/enroll',
    {
      config: { host: true },
      schema: {
        tags: ['hosts'],
        params: Params,
        response: {
          200: Type.Object({
            /** Shown only here; valid until expiresAt and for one use. */
            code: Type.String(),
            expiresAt: Type.Integer(),
          }),
        },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_hosts');
      return createEnrollCode(ctx, request.hostRow.id);
    },
  );

  app.delete(
    '/hosts/:id/token',
    { config: { host: true }, schema: { tags: ['hosts'], params: Params, response: NoContent } },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      ctx.db
        .prepare('UPDATE hosts SET token_hash = NULL, version = version + 1 WHERE id = ?')
        .run(request.hostRow.id);
      ctx.ingest.drop(request.hostRow.id);
      return reply.status(204).send(null);
    },
  );

  app.delete(
    '/hosts/:id',
    {
      config: { host: true },
      schema: {
        tags: ['hosts'],
        params: Params,
        // The host goes with its whole history, so its name is typed to confirm (ARCHITECTURE §10.3).
        body: Body({ confirmName: Type.String({ maxLength: 100 }) }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      if (request.body.confirmName.trim() !== request.hostRow.name) {
        throw new ApiError(400, 'confirm_mismatch', 'Type the host name to delete it');
      }
      ctx.db
        .prepare('UPDATE hosts SET deleted_at = ?, version = version + 1 WHERE id = ?')
        .run(nowSec(ctx.clock), request.hostRow.id);
      ctx.ingest.drop(request.hostRow.id);
      return reply.status(204).send(null);
    },
  );

  app.post(
    '/hosts/:id/restore',
    {
      config: { host: 'deleted' },
      schema: { tags: ['hosts'], params: Params, response: { 200: Host } },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      if (request.hostRow.deleted_at === null) {
        throw new ApiError(409, 'not_deleted', 'The host is not in the trash');
      }
      if (purgeDue(ctx, request.hostRow.deleted_at)) {
        throw new ApiError(
          409,
          'purge_due',
          'The time in the trash is over, the host is being erased',
        );
      }
      ctx.db
        .prepare('UPDATE hosts SET deleted_at = NULL, version = version + 1 WHERE id = ?')
        .run(request.hostRow.id);
      const host = getHost(ctx.db, request.hostRow.id);
      setEtag(reply, host.version);
      return reply200(host);
    },
  );

  app.get(
    '/hosts/:id/access',
    {
      config: { host: true },
      schema: {
        tags: ['hosts'],
        params: Params,
        response: { 200: Type.Object({ items: Type.Array(HostGrant) }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_hosts');
      return hostGrants(ctx, request.hostRow);
    },
  );

  app.put(
    '/hosts/:id/access/:userId',
    {
      config: { host: true },
      schema: {
        tags: ['hosts'],
        params: UserParams,
        body: Body({ categories: Categories }),
        response: { 200: Type.Object({ items: Type.Array(HostGrant) }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_hosts');
      const categories = normalizeCategories(request.body.categories);
      const user = grantee(ctx, request.params.userId);
      tx(ctx.db, () => {
        ctx.db
          .prepare('DELETE FROM host_access WHERE user_id = ? AND host_id = ?')
          .run(user.id, request.hostRow.id);
        const insert = ctx.db.prepare(
          'INSERT INTO host_access (user_id, host_id, category) VALUES (?, ?, ?)',
        );
        for (const c of categories) insert.run(user.id, request.hostRow.id, c);
      });
      return hostGrants(ctx, request.hostRow);
    },
  );

  app.delete(
    '/hosts/:id/access/:userId',
    {
      config: { host: true },
      schema: { tags: ['hosts'], params: UserParams, response: NoContent },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_hosts');
      ctx.db
        .prepare('DELETE FROM host_access WHERE user_id = ? AND host_id = ?')
        .run(request.params.userId, request.hostRow.id);
      return reply.status(204).send(null);
    },
  );
};
