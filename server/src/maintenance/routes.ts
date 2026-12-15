// Backups for administrators: the list, a copy now, a check of a copy.

import { Type } from 'typebox';
import type { Routes } from '../app.ts';
import { requirePermission } from '../auth/permissions.ts';
import { ApiError } from '../errors.ts';
import { BACKUP_ID, type BackupInfo, listBackups, runBackup, verifyBackupById } from './backups.ts';

const Backup = Type.Object({
  id: Type.String(),
  /** auto: the daily copy; manual: asked for, kept until deleted by hand. */
  kind: Type.Union([Type.Literal('auto'), Type.Literal('manual')]),
  createdAt: Type.Integer(),
  appVersion: Type.String(),
  schemaVersion: Type.Integer(),
  size: Type.Integer(),
  counts: Type.Record(Type.String(), Type.Integer()),
  /** The last check; null — never checked. */
  verify: Type.Union([
    Type.Object({ at: Type.Integer(), ok: Type.Boolean(), errors: Type.Array(Type.String()) }),
    Type.Null(),
  ]),
});

const toBackup = (b: BackupInfo) => ({
  id: b.id,
  kind: b.kind,
  createdAt: b.createdAt,
  appVersion: b.appVersion,
  schemaVersion: b.schemaVersion,
  size: b.db.size,
  counts: b.counts,
  verify: b.verify,
});

export const maintenanceRoutes: Routes = (ctx) => async (app) => {
  app.get(
    '/admin/backups',
    {
      schema: {
        tags: ['admin'],
        response: { 200: Type.Object({ items: Type.Array(Backup), total: Type.Integer() }) },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_system');
      const items = listBackups(ctx.config).map(toBackup);
      return { items, total: items.length };
    },
  );

  app.post(
    '/admin/backups',
    { schema: { tags: ['admin'], response: { 201: Backup } } },
    async (request, reply) => {
      requirePermission(request.user, 'manage_system');
      return reply.status(201).send(toBackup(await runBackup(ctx, 'manual', request.user.id)));
    },
  );

  app.post(
    '/admin/backups/:id/verify',
    {
      schema: {
        tags: ['admin'],
        params: Type.Object({ id: Type.String({ pattern: BACKUP_ID }) }),
        response: { 200: Backup },
      },
    },
    async (request) => {
      requirePermission(request.user, 'manage_system');
      if (!listBackups(ctx.config).some((b) => b.id === request.params.id)) {
        throw new ApiError(404, 'not_found', 'Backup not found');
      }
      return toBackup(await verifyBackupById(ctx, request.params.id, request.user.id));
    },
  );
};
