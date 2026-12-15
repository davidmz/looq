// The nightly work and the state it shares with request handling.
import { statfsSync } from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../app.ts';
import { ApiError } from '../errors.ts';
import { getSetting, setSetting } from '../settings.ts';
import { scheduledBackup } from './backups.ts';
import { runVacuum, vacuumDue } from './vacuum.ts';

export type Maintenance = {
  /** A VACUUM is running: changing requests and background writes wait. */
  vacuuming: boolean;
  /** Free bytes on the disk of a directory; replaced in tests. */
  freeBytes: (dir: string) => number;
};

export const createMaintenance = (): Maintenance => ({
  vacuuming: false,
  freeBytes: (dir) => {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  },
});

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * While VACUUM runs the database accepts no writes (a write would wait for it on the only thread).
 * Metrics get a 503 with Retry-After: the agent keeps its buffer and sends it later. Other
 * changes are refused the same way; reads go on.
 */
export const maintenanceGate =
  (ctx: Ctx) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (!ctx.maintenance.vacuuming || SAFE.has(request.method)) return;
    reply.header('retry-after', '30');
    throw new ApiError(
      503,
      'maintenance',
      'The database is being compacted, try again in a minute',
    );
  };

const day = (ctx: Ctx) => new Date(ctx.clock.now()).toISOString().slice(0, 10);

/** Every minute: the daily backup and PRAGMA optimize, and VACUUM when it is due. */
export async function runMaintenance(ctx: Ctx): Promise<void> {
  if (new Date(ctx.clock.now()).getUTCHours() < ctx.config.maintenanceHour) return;
  await scheduledBackup(ctx);
  if (getSetting(ctx.db, 'optimize_day') !== day(ctx)) {
    ctx.db.exec('PRAGMA optimize');
    setSetting(ctx.db, 'optimize_day', day(ctx));
  }
  if (vacuumDue(ctx)) await runVacuum(ctx);
}
