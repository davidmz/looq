// VACUUM (ARCHITECTURE §6.6): the file shrinks and fragmentation goes. It runs in a worker thread
// on its own connection; meanwhile changing requests answer 503 and agents wait with a buffer.
import { statSync } from 'node:fs';
import type { Ctx } from '../app.ts';
import { dbPath } from '../app.ts';
import { nowSec } from '../clock.ts';
import { getSetting, setSetting } from '../settings.ts';
import { logEvent } from '../system-events.ts';
import { setVacuuming } from './idle.ts';
import { inWorker } from './worker-run.ts';

const DAY = 86_400;

/** Due when the last VACUUM is LOOQ_VACUUM_DAYS old, inside the 3 hours after the maintenance hour. */
export function vacuumDue(ctx: Ctx): boolean {
  const now = new Date(ctx.clock.now());
  const hour = now.getUTCHours();
  if (hour < ctx.config.maintenanceHour || hour >= ctx.config.maintenanceHour + 3) return false;
  const sec = nowSec(ctx.clock);
  const last = Number(getSetting(ctx.db, 'last_vacuum'));
  // A new database has nothing to compact: count from the first look.
  if (!last) {
    setSetting(ctx.db, 'last_vacuum', String(sec));
    return false;
  }
  // One attempt a day, so a skipped VACUUM is not retried every minute.
  return (
    sec - last >= ctx.config.vacuumDays * DAY &&
    getSetting(ctx.db, 'vacuum_tried') !== now.toISOString().slice(0, 10)
  );
}

/** skipped: not enough free disk space (journaled). */
export async function runVacuum(ctx: Ctx): Promise<'done' | 'skipped' | 'failed'> {
  const file = dbPath(ctx.config);
  const before = statSync(file).size;
  const free = ctx.maintenance.freeBytes(ctx.config.dataDir);
  setSetting(ctx.db, 'vacuum_tried', new Date(ctx.clock.now()).toISOString().slice(0, 10));
  // VACUUM writes a whole new copy next to the old one.
  if (free < before) {
    logEvent(ctx, 'vacuum.skipped', null, { reason: 'disk space', free, need: before });
    return 'skipped';
  }
  const started = ctx.clock.now();
  let error: string | undefined;
  setVacuuming(ctx, true);
  try {
    await inWorker({ task: 'vacuum', args: { dbPath: file } });
  } catch (e) {
    error = (e as Error).message;
  } finally {
    setVacuuming(ctx, false);
    // Hosts were not heard from meanwhile through no fault of theirs (ARCHITECTURE §8.2).
    ctx.states.resume();
  }
  if (error) {
    logEvent(ctx, 'vacuum.failed', null, { error });
    return 'failed';
  }
  setSetting(ctx.db, 'last_vacuum', String(nowSec(ctx.clock)));
  logEvent(ctx, 'vacuum.done', null, {
    before,
    after: statSync(file).size,
    ms: ctx.clock.now() - started,
  });
  return 'done';
}
