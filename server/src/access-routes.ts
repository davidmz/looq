// Granting access (API.md §4, §5): who sees a host or a group.
import { Type } from 'typebox';
import type { Ctx } from './app.ts';
import { ApiError } from './errors.ts';
import { ID } from './ingest/parse.ts';

export const Grantee = Type.Object({
  id: Type.Integer(),
  name: Type.String(),
  email: Type.String(),
});

export const HostGrant = Type.Object({
  user: Grantee,
  /** ['*'] — the whole host. */
  categories: Type.Array(Type.String()),
  /** Where it comes from: a grant on the host or on its group (revoked there). */
  via: Type.Union([Type.Literal('host'), Type.Literal('group')]),
});

export const GroupGrant = Type.Object({ user: Grantee });

export const Categories = Type.Array(Type.String({ maxLength: 100 }), {
  minItems: 1,
  maxItems: 200,
});

/** '*' alone or category ids; '*' among others is just '*'. */
export function normalizeCategories(list: string[]): string[] {
  if (list.includes('*')) return ['*'];
  const bad = list.filter((c) => !ID.test(c));
  if (bad.length > 0) {
    throw new ApiError(
      400,
      'validation_failed',
      `Categories must match [a-z0-9_]+: ${bad.join(', ')}`,
    );
  }
  return [...new Set(list)].sort();
}

type GranteeRow = { user_id: number; name: string; email: string };

export function grantee(ctx: Ctx, userId: number) {
  const user = ctx.db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(userId) as
    | { id: number; name: string; email: string }
    | undefined;
  if (!user) throw new ApiError(404, 'not_found', 'User not found');
  return user;
}

export function hostGrants(ctx: Ctx, host: { id: number; group_id: number | null }) {
  const direct = ctx.db
    .prepare(
      `SELECT a.user_id, u.name, u.email, group_concat(a.category, ' ') AS categories
       FROM host_access a JOIN users u ON u.id = a.user_id
       WHERE a.host_id = ? GROUP BY a.user_id ORDER BY u.name, u.id`,
    )
    .all(host.id) as (GranteeRow & { categories: string })[];
  const viaGroup = ctx.db
    .prepare(
      `SELECT a.user_id, u.name, u.email FROM group_access a JOIN users u ON u.id = a.user_id
       WHERE a.group_id = ? ORDER BY u.name, u.id`,
    )
    .all(host.group_id) as GranteeRow[];
  const user = (r: GranteeRow) => ({ id: r.user_id, name: r.name, email: r.email });
  return {
    items: [
      ...direct.map((r) => ({
        user: user(r),
        categories: r.categories.split(' ').sort(),
        via: 'host' as const,
      })),
      ...viaGroup.map((r) => ({ user: user(r), categories: ['*'], via: 'group' as const })),
    ],
  };
}

export function groupGrants(ctx: Ctx, groupId: number) {
  const rows = ctx.db
    .prepare(
      `SELECT a.user_id, u.name, u.email FROM group_access a JOIN users u ON u.id = a.user_id
       WHERE a.group_id = ? ORDER BY u.name, u.id`,
    )
    .all(groupId) as GranteeRow[];
  return { items: rows.map((r) => ({ user: { id: r.user_id, name: r.name, email: r.email } })) };
}
