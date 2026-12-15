import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import { ApiError } from '../errors.ts';
import { findUserByEmail, normalizeEmail } from '../users/users.ts';
import { hashToken, newToken } from './crypto.ts';
import { ADMIN_ROLE } from './permissions.ts';

export type InviteRow = {
  id: number;
  email: string | null;
  role: string;
  invited_by: number | null;
  created_at: number;
  expires_at: number;
};

/** The token is in the fragment: it stays out of server and proxy logs. */
export const inviteLink = (ctx: Ctx, token: string) => `${ctx.config.publicUrl}/invite#${token}`;

export function createInvite(
  ctx: Ctx,
  opts: { email: string | null; role: string; invitedBy: number | null },
) {
  const email = opts.email === null ? null : normalizeEmail(opts.email);
  if (email !== null && findUserByEmail(ctx.db, email)) {
    throw new ApiError(409, 'email_taken', 'A user with this email already exists');
  }
  // A new invite to the same address replaces the old one: only the latest link works.
  if (email !== null) {
    ctx.db.prepare('DELETE FROM invites WHERE email = ? AND accepted_at IS NULL').run(email);
  }
  const token = newToken();
  const now = nowSec(ctx.clock);
  const expiresAt = now + ctx.config.inviteDays * 86_400;
  const { lastInsertRowid } = ctx.db
    .prepare(
      'INSERT INTO invites (email, role, token_hash, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(email, opts.role, hashToken(token), opts.invitedBy, now, expiresAt);
  return {
    id: Number(lastInsertRowid),
    email,
    role: opts.role,
    expiresAt,
    link: inviteLink(ctx, token),
  };
}

/** A pending invite by token. Unknown, accepted and expired ones look the same. */
export function findPendingInvite(ctx: Ctx, token: string): InviteRow {
  const invite = ctx.db
    .prepare(
      'SELECT * FROM invites WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?',
    )
    .get(hashToken(token), nowSec(ctx.clock)) as InviteRow | undefined;
  if (!invite) {
    throw new ApiError(404, 'invite_invalid', 'Invite not found, already accepted or expired');
  }
  return invite;
}

/**
 * While there are no users, every start issues a new link for the first administrator and
 * earlier such links stop working.
 */
export function ensureFirstAdminInvite(ctx: Ctx): string | null {
  const { n } = ctx.db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
  if (n > 0) return null;
  ctx.db
    .prepare(
      'DELETE FROM invites WHERE email IS NULL AND invited_by IS NULL AND accepted_at IS NULL',
    )
    .run();
  return createInvite(ctx, { email: null, role: ADMIN_ROLE, invitedBy: null }).link;
}
