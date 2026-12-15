// Password reset by a link from an email. The token sits in the fragment (/reset#<token>) and
// the client sends it in the body, so it stays out of server logs.
import { Type } from 'typebox';
import type { Routes } from '../app.ts';
import { nowSec } from '../clock.ts';
import { tx } from '../db/db.ts';
import { ApiError } from '../errors.ts';
import { sendMailQuietly } from '../notify/mail.ts';
import { TEXTS } from '../notify/texts.ts';
import { Body, NoContent } from '../schema.ts';
import { logEvent } from '../system-events.ts';
import { findUserByEmail, normalizeEmail } from '../users/users.ts';
import { hashPassword, hashToken, newToken } from './crypto.ts';
import { attemptKeys, loginLimiter } from './rate-limit.ts';
import { checkNewPassword } from './routes.ts';
import { revokeSessions } from './sessions.ts';

export const passwordResetRoutes: Routes = (ctx) => async (app) => {
  const limiter = loginLimiter(ctx);

  // Always 204: the answer does not tell whether the address is known.
  app.post(
    '/auth/password-reset',
    {
      config: { public: true },
      schema: {
        tags: ['auth'],
        body: Body({ email: Type.String({ maxLength: 254 }) }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      const email = normalizeEmail(request.body.email);
      const keys = Object.values(attemptKeys(request.ip, email));
      if (limiter.isBlocked(keys)) {
        throw new ApiError(429, 'too_many_attempts', 'Too many requests, wait a minute');
      }
      limiter.fail(keys);
      const user = findUserByEmail(ctx.db, email);
      if (user && user.disabled_at === null && ctx.mailer) {
        const token = newToken();
        const now = nowSec(ctx.clock);
        tx(ctx.db, () => {
          ctx.db
            .prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL')
            .run(user.id);
          ctx.db
            .prepare(
              'INSERT INTO password_resets (user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)',
            )
            .run(user.id, hashToken(token), now, now + ctx.config.passwordResetMin * 60);
        });
        const t = TEXTS[user.locale].reset;
        // Not awaited: waiting for SMTP only for known addresses would tell them apart by time.
        sendMailQuietly(ctx, {
          to: user.email,
          subject: t.subject,
          text: t.text(`${ctx.config.publicUrl}/reset#${token}`, ctx.config.passwordResetMin),
        }).catch(() => {}); // the journal may be closed by then
      }
      return reply.status(204).send(null);
    },
  );

  app.post(
    '/auth/password-reset/confirm',
    {
      config: { public: true },
      schema: {
        tags: ['auth'],
        body: Body({
          token: Type.String({ minLength: 1, maxLength: 200 }),
          password: Type.String({ maxLength: 1024 }),
        }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      checkNewPassword(ctx.config.passwordMinLength, request.body.password);
      const passwordHash = await hashPassword(request.body.password);
      tx(ctx.db, () => {
        const now = nowSec(ctx.clock);
        const reset = ctx.db
          .prepare(
            `SELECT r.id, r.user_id FROM password_resets r JOIN users u ON u.id = r.user_id
             WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > ? AND u.disabled_at IS NULL`,
          )
          .get(hashToken(request.body.token), now) as { id: number; user_id: number } | undefined;
        if (!reset) throw new ApiError(404, 'reset_invalid', 'The link is invalid or expired');
        ctx.db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(now, reset.id);
        ctx.db
          .prepare('UPDATE users SET password_hash = ?, version = version + 1 WHERE id = ?')
          .run(passwordHash, reset.user_id);
        revokeSessions(ctx, reset.user_id); // every earlier sign-in ends
        logEvent(ctx, 'user.password_reset', reset.user_id);
      });
      return reply.status(204).send(null);
    },
  );
};
