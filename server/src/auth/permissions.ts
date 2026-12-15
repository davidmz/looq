// Permissions by role (ARCHITECTURE §9.1). Only this file knows role names: routes ask can().
import type { Db } from '../db/db.ts';
import { ApiError } from '../errors.ts';

export type Permission =
  | 'manage_users'
  /** Add hosts and groups, issue tokens, grant access, override thresholds, hide graphs. */
  | 'manage_hosts'
  /** See every host without a grant. */
  | 'view_all_hosts'
  /** Integrations, backups and the system journal. */
  | 'manage_system';

const roles: Record<string, ReadonlySet<Permission>> = {
  admin: new Set<Permission>(['manage_users', 'manage_hosts', 'view_all_hosts', 'manage_system']),
  user: new Set(),
};

export const ROLES = Object.keys(roles);
export const ADMIN_ROLE = 'admin';
export const DEFAULT_ROLE = 'user';

export function can(user: { role: string }, permission: Permission): boolean {
  return roles[user.role]?.has(permission) ?? false;
}

export function requirePermission(user: { role: string }, permission: Permission): void {
  if (!can(user, permission)) throw new ApiError(403, 'forbidden', 'Not allowed');
}

/** Active users other than exceptId who manage users; zero means exceptId is the last admin. */
export function otherActiveManagers(db: Db, exceptId: number): number {
  const rows = db
    .prepare('SELECT role FROM users WHERE disabled_at IS NULL AND id != ?')
    .all(exceptId) as { role: string }[];
  return rows.filter((u) => can(u, 'manage_users')).length;
}
