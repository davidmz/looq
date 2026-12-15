import { Type } from 'typebox';
import type { Routes } from '../app.ts';
import { nowSec } from '../clock.ts';
import { LOCALES } from '../config.ts';
import { tx } from '../db/db.ts';
import { ApiError } from '../errors.ts';
import { sendMailQuietly } from '../notify/mail.ts';
import { TEXTS } from '../notify/texts.ts';
import { Body, NoContent } from '../schema.ts';
import {
  Email,
  findUserByEmail,
  getUser,
  Name,
  normalizeEmail,
  toUser,
  User,
  type UserRow,
} from '../users/users.ts';
import { getDummyHash, hashPassword, verifyPassword } from './crypto.ts';
import { createInvite, findPendingInvite, type InviteRow } from './invites.ts';
import { DEFAULT_ROLE, ROLES, requirePermission } from './permissions.ts';
import { attemptKeys, loginLimiter } from './rate-limit.ts';
import { endSession, startSession } from './sessions.ts';

export const Password = Type.String({ minLength: 1, maxLength: 1024 });
const Token = Type.String({ minLength: 1, maxLength: 200 });

/** The minimum length comes from the environment, so it is checked here, not in the schema. */
export function checkNewPassword(minLength: number, password: string, path = '/password'): void {
  if ([...password].length < minLength) {
    const message = `The password must be at least ${minLength} characters`;
    throw new ApiError(400, 'validation_failed', message, [{ path, message }]);
  }
}

const Invite = Type.Object({
  id: Type.Integer(),
  email: Type.Union([Type.String(), Type.Null()]),
  role: Type.String(),
  createdAt: Type.Integer(),
  expiresAt: Type.Integer(),
});

const toInvite = (i: InviteRow) => ({
  id: i.id,
  email: i.email,
  role: i.role,
  createdAt: i.created_at,
  expiresAt: i.expires_at,
});

export const authRoutes: Routes = (ctx) => async (app) => {
  const limiter = loginLimiter(ctx);

  app.post(
    '/auth/login',
    {
      config: { public: true },
      schema: {
        tags: ['auth'],
        body: Body({ email: Type.String({ maxLength: 254 }), password: Password }),
        response: { 200: User },
      },
    },
    async (request, reply) => {
      const email = normalizeEmail(request.body.email);
      const user = findUserByEmail(ctx.db, email);
      const { address, account } = attemptKeys(request.ip, email);
      const keys = [address, account];
      if (limiter.isBlocked(keys)) {
        throw new ApiError(429, 'too_many_attempts', 'Too many failed attempts, wait a minute');
      }
      const ok = await verifyPassword(
        request.body.password,
        user?.password_hash ?? (await getDummyHash()),
      );
      if (!user || !ok) {
        limiter.fail(keys);
        throw new ApiError(401, 'invalid_credentials', 'Wrong email or password');
      }
      if (user.disabled_at !== null) {
        throw new ApiError(403, 'user_disabled', 'The user is disabled');
      }
      limiter.reset(account);
      startSession(ctx, reply, user.id);
      return toUser(user);
    },
  );

  app.post(
    '/auth/logout',
    { config: { public: true }, schema: { tags: ['auth'], response: NoContent } },
    async (request, reply) => {
      endSession(ctx, request, reply);
      return reply.status(204).send(null);
    },
  );

  app.post(
    '/auth/invite/check',
    {
      config: { public: true },
      schema: {
        tags: ['auth'],
        body: Body({ token: Token }),
        response: {
          200: Type.Object({
            /** null: the first administrator's invite, they enter the address */
            email: Type.Union([Type.String(), Type.Null()]),
            expiresAt: Type.Integer(),
          }),
        },
      },
    },
    async (request) => {
      const invite = findPendingInvite(ctx, request.body.token);
      return { email: invite.email, expiresAt: invite.expires_at };
    },
  );

  app.post(
    '/auth/invite/accept',
    {
      config: { public: true },
      schema: {
        tags: ['auth'],
        body: Body({
          token: Token,
          name: Name,
          password: Password,
          /** Only for an invite without an address. */
          email: Type.Optional(Email),
          /** The browser language; without it LOOQ_DEFAULT_LOCALE. */
          locale: Type.Optional(Type.Enum(LOCALES)),
        }),
        response: { 201: User },
      },
    },
    async (request, reply) => {
      const { token, password } = request.body;
      const name = request.body.name.trim();
      if (!name) throw new ApiError(400, 'validation_failed', 'The name cannot be empty');
      checkNewPassword(ctx.config.passwordMinLength, password);
      findPendingInvite(ctx, token); // before the slow hashing
      const passwordHash = await hashPassword(password);

      const user = tx(ctx.db, () => {
        const invite = findPendingInvite(ctx, token);
        const email = invite.email ?? (request.body.email && normalizeEmail(request.body.email));
        if (!email) throw new ApiError(400, 'validation_failed', 'Enter an email');
        if (findUserByEmail(ctx.db, email)) {
          throw new ApiError(409, 'email_taken', 'A user with this email already exists');
        }
        const now = nowSec(ctx.clock);
        const { lastInsertRowid } = ctx.db
          .prepare(
            'INSERT INTO users (email, name, password_hash, role, locale, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(
            email,
            name,
            passwordHash,
            invite.role,
            request.body.locale ?? ctx.config.defaultLocale,
            now,
          );
        const id = Number(lastInsertRowid);
        ctx.db.prepare('UPDATE invites SET accepted_at = ? WHERE id = ?').run(now, invite.id);
        startSession(ctx, reply, id);
        return getUser(ctx.db, id) as UserRow;
      });
      return reply.status(201).send(toUser(user));
    },
  );

  app.get(
    '/invites',
    {
      schema: {
        tags: ['users'],
        response: { 200: Type.Object({ items: Type.Array(Invite), total: Type.Integer() }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_users');
      const rows = ctx.db
        .prepare(
          'SELECT * FROM invites WHERE accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC, id DESC',
        )
        .all(nowSec(ctx.clock)) as InviteRow[];
      return { items: rows.map(toInvite), total: rows.length };
    },
  );

  app.post(
    '/invites',
    {
      schema: {
        tags: ['users'],
        body: Body({ email: Email, role: Type.Optional(Type.Enum(ROLES)) }),
        response: {
          // The link is returned even when the letter is sent: mail may not arrive.
          201: Type.Object({
            id: Type.Integer(),
            email: Type.String(),
            role: Type.String(),
            expiresAt: Type.Integer(),
            link: Type.String(),
          }),
        },
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_users');
      const invite = tx(ctx.db, () =>
        createInvite(ctx, {
          email: request.body.email,
          role: request.body.role ?? DEFAULT_ROLE,
          invitedBy: request.user.id,
        }),
      );
      const t = TEXTS[ctx.config.defaultLocale].invite;
      await sendMailQuietly(ctx, {
        to: invite.email as string,
        subject: t.subject,
        text: t.text(invite.link, ctx.config.inviteDays),
      });
      return reply.status(201).send({ ...invite, email: invite.email ?? '' });
    },
  );

  app.delete(
    '/invites/:id',
    {
      schema: {
        tags: ['users'],
        params: Type.Object({ id: Type.Integer() }),
        response: NoContent,
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_users');
      const { changes } = ctx.db
        .prepare('DELETE FROM invites WHERE id = ? AND accepted_at IS NULL')
        .run(request.params.id);
      if (!changes) throw new ApiError(404, 'not_found', 'Invite not found');
      return reply.status(204).send(null);
    },
  );
};
