// Cookie sessions (webapp-stack, SERVER §6).
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import { ApiError } from '../errors.ts';
import type { UserRow } from '../users/users.ts';
import { hashToken, newToken } from './crypto.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in user. Set on every route except config.public and config.agent ones. */
    user: UserRow;
  }
  interface FastifyContextConfig {
    /** Open without login. */
    public?: boolean;
    /** The agent protocol: Bearer token instead of a session, no CSRF check. */
    agent?: boolean;
  }
}

export const SESSION_COOKIE = 'looq_session';
const DAY = 86_400;
/** A session is extended at most this often, so requests do not write to the database. */
const REFRESH_EVERY = 3600;

type SessionRow = { id: number; user_id: number; last_seen_at: number; expires_at: number };

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

function setSessionCookie(ctx: Ctx, reply: FastifyReply, token: string, maxAge: number) {
  const secure = ctx.config.publicUrl.startsWith('https:') ? '; Secure' : '';
  reply.header(
    'set-cookie',
    `${SESSION_COOKIE}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure}`,
  );
}

export function startSession(ctx: Ctx, reply: FastifyReply, userId: number): void {
  const token = newToken();
  const now = nowSec(ctx.clock);
  const ttl = ctx.config.sessionDays * DAY;
  ctx.db
    .prepare(
      'INSERT INTO sessions (user_id, token_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(userId, hashToken(token), now, now, now + ttl);
  setSessionCookie(ctx, reply, token, ttl);
}

export function endSession(ctx: Ctx, request: FastifyRequest, reply: FastifyReply): void {
  const token = readCookie(request.headers.cookie, SESSION_COOKIE);
  if (token) ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  setSessionCookie(ctx, reply, '', 0);
}

/** Ends the user's other sessions (password change) or all of them (disabled user). */
export function revokeSessions(ctx: Ctx, userId: number, exceptRequest?: FastifyRequest): void {
  const keep = exceptRequest && readCookie(exceptRequest.headers.cookie, SESSION_COOKIE);
  ctx.db
    .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?')
    .run(userId, keep ? hashToken(keep) : null);
}

/** The user of the session cookie, or null. */
export function authenticate(
  ctx: Ctx,
  request: FastifyRequest,
  reply: FastifyReply,
): UserRow | null {
  const token = readCookie(request.headers.cookie, SESSION_COOKIE);
  if (!token) return null;
  const session = ctx.db
    .prepare('SELECT id, user_id, last_seen_at, expires_at FROM sessions WHERE token_hash = ?')
    .get(hashToken(token)) as SessionRow | undefined;
  const now = nowSec(ctx.clock);
  if (!session) return null;
  if (session.expires_at <= now) {
    // Cleaning up is best effort: during VACUUM the write fails, the next request retries.
    try {
      ctx.db.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
    } catch {}
    return null;
  }
  const user = ctx.db
    .prepare('SELECT * FROM users WHERE id = ? AND disabled_at IS NULL')
    .get(session.user_id) as UserRow | undefined;
  if (!user) return null;

  // Not during VACUUM: the write would wait for it, and the page asked only to read.
  if (now - session.last_seen_at >= REFRESH_EVERY && !ctx.maintenance.vacuuming) {
    const ttl = ctx.config.sessionDays * DAY;
    ctx.db
      .prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .run(now, now + ttl, session.id);
    setSessionCookie(ctx, reply, token, ttl);
  }
  return user;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * onRequest hook of /api/v1: the CSRF check of changing requests, then login.
 * A foreign form cannot set X-Requested-With, and a cross-origin script needs CORS for it.
 */
export const guard = (ctx: Ctx) => async (request: FastifyRequest, reply: FastifyReply) => {
  const config = request.routeOptions.config;
  if (config.agent) return;
  if (!SAFE_METHODS.has(request.method) && !request.headers['x-requested-with']) {
    throw new ApiError(403, 'csrf_failed', 'X-Requested-With header is required');
  }
  if (config.public) return;
  const user = authenticate(ctx, request, reply);
  if (!user) throw new ApiError(401, 'unauthorized', 'Login required');
  request.user = user;
};
