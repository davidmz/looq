// Writes and VACUUM (ARCHITECTURE §6.6): while it runs, the main connection must not wait for the
// database lock — a write would block the only thread. Writers either wait here for the end
// (whenIdle), or fail fast with SQLITE_BUSY, which the error handler answers with a 503.
import { BUSY_TIMEOUT_MS, type Db } from '../db/db.ts';

type Idle = { db: Db; maintenance: { vacuuming: boolean } };

/** Marks the start and the end of a VACUUM; during it a locked database fails at once. */
export function setVacuuming(ctx: Idle, on: boolean): void {
  ctx.maintenance.vacuuming = on;
  ctx.db.exec(`PRAGMA busy_timeout = ${on ? 0 : BUSY_TIMEOUT_MS}`);
}

/**
 * Resolves when no VACUUM runs. Write right after it, without another await: the flag cannot
 * change in between, since it is only set from a timer callback.
 */
export async function whenIdle(ctx: Idle, pollMs = 200): Promise<void> {
  while (ctx.maintenance.vacuuming) await new Promise((r) => setTimeout(r, pollMs));
}
