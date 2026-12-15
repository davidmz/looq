// Background loops in the server process (webapp-stack, SERVER §15). A run does not start while
// the previous one is still going; jobs are idempotent and read time from ctx.clock.
import type { Ctx } from './app.ts';
import { runMaintenance } from './maintenance/maintenance.ts';
import { purgeTrash } from './maintenance/trash.ts';
import { purgeOutbox, sendPending } from './notify/send.ts';
import { runRetention } from './rollups/retention.ts';
import { runRollups } from './rollups/rollups.ts';

export type Job = { name: string; everyMs: number; run: () => unknown };

type Log = { error(obj: unknown, msg: string): void };

export const hubJobs = (ctx: Ctx): Job[] => {
  // A VACUUM is running: every other job writes to the database and would wait for it.
  const idle = (run: () => unknown) => () => (ctx.maintenance.vacuuming ? undefined : run());
  return [
    { name: 'states', everyMs: 5000, run: idle(() => ctx.states.tick()) },
    {
      name: 'notify',
      everyMs: 5000,
      run: idle(() => {
        ctx.queue.resumeMutes();
        return sendPending(ctx);
      }),
    },
    {
      name: 'reminders',
      everyMs: 60_000,
      run: idle(() => ctx.queue.remind(ctx.config.remindHours)),
    },
    { name: 'outbox', everyMs: 3_600_000, run: idle(() => purgeOutbox(ctx)) },
    { name: 'rollups', everyMs: 60_000, run: idle(() => runRollups(ctx)) },
    { name: 'retention', everyMs: 3_600_000, run: idle(() => runRetention(ctx)) },
    { name: 'trash', everyMs: 300_000, run: idle(() => purgeTrash(ctx)) },
    { name: 'geoip', everyMs: 6 * 3_600_000, run: idle(() => ctx.geoip.update()) },
    { name: 'maintenance', everyMs: 60_000, run: () => runMaintenance(ctx) },
  ];
};

/** Starts the loops; the returned function stops them. */
export function startJobs(jobs: Job[], log: Log): () => void {
  const timers = jobs.map((job) => {
    let running = false;
    return setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await job.run();
      } catch (e) {
        log.error(e, `job ${job.name} failed`);
      } finally {
        running = false;
      }
    }, job.everyMs);
  });
  return () => {
    for (const t of timers) clearInterval(t);
  };
}
