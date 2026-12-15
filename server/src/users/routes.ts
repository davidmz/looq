import { Type } from 'typebox';
import type { Ctx, Routes } from '../app.ts';
import { hashPassword, verifyPassword } from '../auth/crypto.ts';
import { can, otherActiveManagers, ROLES, requirePermission } from '../auth/permissions.ts';
import { checkNewPassword } from '../auth/routes.ts';
import { revokeSessions } from '../auth/sessions.ts';
import { nowSec } from '../clock.ts';
import { LOCALES } from '../config.ts';
import { tx } from '../db/db.ts';
import { ApiError } from '../errors.ts';
import { Body } from '../schema.ts';
import { checkVersion, expectedVersion, IfMatch, setEtag } from '../versions.ts';
import { getUser, Name, NOTIFY_LEVELS, toUser, User, type UserRow } from './users.ts';

/** Loads a user and checks the version, inside the transaction that changes it. */
function lockUser(ctx: Ctx, id: number, expected: number): UserRow {
  const user = getUser(ctx.db, id);
  if (!user) throw new ApiError(404, 'not_found', 'User not found');
  checkVersion(user.version, expected, () => toUser(user));
  return user;
}

export const userRoutes: Routes = (ctx) => async (app) => {
  app.get(
    '/me',
    { schema: { tags: ['users'], response: { 200: User } } },
    async (request, reply) => {
      setEtag(reply, request.user.version);
      return toUser(request.user);
    },
  );

  app.patch(
    '/me',
    {
      schema: {
        tags: ['users'],
        headers: IfMatch,
        body: Body({
          name: Type.Optional(Name),
          locale: Type.Optional(Type.Enum(LOCALES)),
          notifyLevel: Type.Optional(Type.Enum(NOTIFY_LEVELS)),
          notifyEmail: Type.Optional(Type.Boolean()),
          password: Type.Optional(Type.String({ maxLength: 1024 })),
          currentPassword: Type.Optional(Type.String({ maxLength: 1024 })),
        }),
        response: { 200: User },
      },
    },
    async (request, reply) => {
      const expected = expectedVersion(request);
      const me = request.user;
      const { password, currentPassword } = request.body;
      const name = request.body.name?.trim();
      if (name === '') throw new ApiError(400, 'validation_failed', 'The name cannot be empty');

      let passwordHash: string | undefined;
      if (password !== undefined) {
        checkNewPassword(ctx.config.passwordMinLength, password);
        if (!currentPassword || !(await verifyPassword(currentPassword, me.password_hash))) {
          throw new ApiError(403, 'wrong_password', 'The current password is wrong');
        }
        passwordHash = await hashPassword(password);
      }

      const updated = tx(ctx.db, () => {
        const user = lockUser(ctx, me.id, expected);
        ctx.db
          .prepare(
            `UPDATE users SET name = ?, locale = ?, notify_level = ?, notify_email = ?,
               password_hash = ?, version = version + 1 WHERE id = ?`,
          )
          .run(
            name ?? user.name,
            request.body.locale ?? user.locale,
            request.body.notifyLevel ?? user.notify_level,
            request.body.notifyEmail === undefined
              ? user.notify_email
              : Number(request.body.notifyEmail),
            passwordHash ?? user.password_hash,
            user.id,
          );
        // Other devices sign in again with the new password.
        if (passwordHash) {
          revokeSessions(ctx, user.id, request);
          // A link sent before the change must not set the old kind of password again.
          ctx.db
            .prepare('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL')
            .run(nowSec(ctx.clock), user.id);
        }
        return getUser(ctx.db, user.id) as UserRow;
      });
      setEtag(reply, updated.version);
      return toUser(updated);
    },
  );

  app.get(
    '/users',
    {
      schema: {
        tags: ['users'],
        response: { 200: Type.Object({ items: Type.Array(User), total: Type.Integer() }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_users');
      const rows = ctx.db.prepare('SELECT * FROM users ORDER BY name, id').all() as UserRow[];
      return { items: rows.map(toUser), total: rows.length };
    },
  );

  app.patch(
    '/users/:id',
    {
      schema: {
        tags: ['users'],
        params: Type.Object({ id: Type.Integer() }),
        headers: IfMatch,
        body: Body({
          role: Type.Optional(Type.Enum(ROLES)),
          disabled: Type.Optional(Type.Boolean()),
        }),
        response: { 200: User },
      },
    },
    async (request, reply) => {
      requirePermission(request.user, 'manage_users');
      const expected = expectedVersion(request);

      const updated = tx(ctx.db, () => {
        const user = lockUser(ctx, request.params.id, expected);
        const role = request.body.role ?? user.role;
        const disabled = request.body.disabled ?? user.disabled_at !== null;
        const losesManagement =
          can(user, 'manage_users') &&
          user.disabled_at === null &&
          (disabled || !can({ role }, 'manage_users'));
        if (losesManagement && otherActiveManagers(ctx.db, user.id) === 0) {
          throw new ApiError(
            409,
            'last_admin',
            'The last administrator cannot be demoted or disabled',
          );
        }
        const disabledAt = disabled ? (user.disabled_at ?? nowSec(ctx.clock)) : null;
        ctx.db
          .prepare('UPDATE users SET role = ?, disabled_at = ?, version = version + 1 WHERE id = ?')
          .run(role, disabledAt, user.id);
        if (disabled && user.disabled_at === null) revokeSessions(ctx, user.id);
        return getUser(ctx.db, user.id) as UserRow;
      });
      setEtag(reply, updated.version);
      return toUser(updated);
    },
  );
};
