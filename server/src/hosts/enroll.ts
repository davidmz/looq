import { randomBytes } from 'node:crypto';
import { Type } from 'typebox';
import type { Ctx, Routes } from '../app.ts';
import { hashToken, newToken } from '../auth/crypto.ts';
import { attemptKeys, loginLimiter } from '../auth/rate-limit.ts';
import { nowSec } from '../clock.ts';
import { tx } from '../db/db.ts';
import { ApiError } from '../errors.ts';
import { Body } from '../schema.ts';

/** How long an install command stays valid. */
export const ENROLL_TTL_SEC = 600;

const Code = Type.String({ minLength: 1, maxLength: 100 });

/** A fresh code for the host; earlier unused ones stop working, only the latest command is valid. */
export function createEnrollCode(ctx: Ctx, hostId: number) {
  // 128 bits, unrelated to the host token: the token does not exist until the code is spent.
  const code = randomBytes(16).toString('base64url');
  const now = nowSec(ctx.clock);
  const expiresAt = now + ENROLL_TTL_SEC;
  tx(ctx.db, () => {
    ctx.db.prepare('DELETE FROM enroll_codes WHERE host_id = ? AND used_at IS NULL').run(hostId);
    ctx.db
      .prepare(
        'INSERT INTO enroll_codes (host_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run(hostId, hashToken(code), now, expiresAt);
  });
  return { code, expiresAt };
}

/**
 * Spends the code and issues a new token for its host (the old one stops working).
 * Unknown, spent, expired and "the host is gone" look the same.
 */
export function redeemEnrollCode(ctx: Ctx, code: string): string {
  const now = nowSec(ctx.clock);
  const token = newToken();
  const hostId = tx(ctx.db, () => {
    // One UPDATE decides who wins when the same code arrives twice at once.
    const row = ctx.db
      .prepare(
        `UPDATE enroll_codes SET used_at = ?
         WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
           AND host_id IN (SELECT id FROM hosts WHERE deleted_at IS NULL AND archived_at IS NULL)
         RETURNING host_id`,
      )
      .get(now, hashToken(code), now) as { host_id: number } | undefined;
    if (!row) return null;
    ctx.db
      .prepare('UPDATE hosts SET token_hash = ?, version = version + 1 WHERE id = ?')
      .run(hashToken(token), row.host_id);
    return row.host_id;
  });
  if (hostId === null) {
    throw new ApiError(404, 'enroll_invalid', 'Code not found, already used or expired');
  }
  ctx.ingest.drop(hostId);
  return token;
}

export const enrollRoutes: Routes = (ctx) => async (app) => {
  const limiter = loginLimiter(ctx);

  app.post(
    '/enroll',
    {
      // not a session: the code itself is the credential, so no cookie login and no CSRF header
      config: { agent: true },
      schema: {
        tags: ['agent'],
        summary: 'Exchange a one-time install code for the host token',
        body: Body({ code: Code }),
        response: { 200: Type.Object({ token: Type.String() }) },
      },
    },
    async (request) => {
      const keys = [attemptKeys(request.ip, '').address];
      if (limiter.isBlocked(keys)) {
        throw new ApiError(429, 'too_many_attempts', 'Too many attempts, wait a minute');
      }
      try {
        return { token: redeemEnrollCode(ctx, request.body.code) };
      } catch (e) {
        limiter.fail(keys);
        throw e;
      }
    },
  );
};
