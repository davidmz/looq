// Erasing deleted hosts (ARCHITECTURE §10.3): after LOOQ_TRASH_DAYS in the trash a host goes with
// its whole history. Samples and rollups are deleted per series in portions, each portion its own
// transaction, so a host with millions of rows never holds the database for long.
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import { tx } from '../db/db.ts';
import { logEvent } from '../system-events.ts';

/**
 * From this moment on a deleted host is the purge's: it erases history in portions, so a restore
 * would bring back a host with part of its data gone.
 */
const purgeCutoff = (ctx: Ctx) => nowSec(ctx.clock) - ctx.config.trashDays * 86_400;
export const purgeDue = (ctx: Ctx, deletedAt: number) => deletedAt <= purgeCutoff(ctx);

const HISTORY = ['samples', 'rollup_5m', 'rollup_1h', 'rollup_1d'] as const;

/**
 * Erases what is due, for at most budgetMs (the rest waits for the next run). Returns the number
 * of hosts erased completely.
 */
export function purgeTrash(ctx: Ctx, opts: { portion?: number; budgetMs?: number } = {}): number {
  const { portion = 10_000, budgetMs = 1000 } = opts;
  const { db } = ctx;
  const started = performance.now();
  const hosts = db
    .prepare(
      'SELECT id, public_id, name FROM hosts WHERE deleted_at IS NOT NULL AND deleted_at <= ?',
    )
    .all(purgeCutoff(ctx)) as {
    id: number;
    public_id: string;
    name: string;
  }[];
  let erased = 0;
  for (const host of hosts) {
    const seriesIds = (
      db
        .prepare('SELECT s.id FROM series s JOIN graphs g ON g.id = s.graph_id WHERE g.host_id = ?')
        .all(host.id) as { id: number }[]
    ).map((r) => r.id);

    let left = false;
    for (const id of seriesIds) {
      for (const table of HISTORY) {
        // The key is (series_id, ts): the portion ends at the ts of its last row.
        const del = db.prepare(`DELETE FROM ${table} WHERE series_id = ? AND ts <= ?`);
        const edge = db.prepare(
          `SELECT ts FROM ${table} WHERE series_id = ? ORDER BY ts LIMIT 1 OFFSET ?`,
        );
        for (;;) {
          if (performance.now() - started > budgetMs) {
            left = true;
            break;
          }
          const cut = edge.get(id, portion - 1) as { ts: number } | undefined;
          tx(db, () => del.run(id, cut?.ts ?? Number.MAX_SAFE_INTEGER));
          if (!cut) break;
        }
        if (left) break;
      }
      if (left) break;
      db.prepare('DELETE FROM rollup_dirty WHERE series_id = ?').run(id);
    }
    if (left) return erased;

    // What is left references the host and its series: children first.
    tx(db, () => {
      db.prepare('DELETE FROM alert_events WHERE host_id = ?').run(host.id);
      db.prepare('DELETE FROM outbox WHERE host_id = ?').run(host.id);
      db.prepare('DELETE FROM mutes WHERE host_id = ?').run(host.id);
      db.prepare('DELETE FROM host_access WHERE host_id = ?').run(host.id);
      db.prepare(
        'DELETE FROM series WHERE graph_id IN (SELECT id FROM graphs WHERE host_id = ?)',
      ).run(host.id);
      db.prepare('DELETE FROM graphs WHERE host_id = ?').run(host.id);
      db.prepare('DELETE FROM hosts WHERE id = ?').run(host.id);
      logEvent(ctx, 'host.purged', null, { id: host.public_id, name: host.name });
    });
    ctx.states.forget(seriesIds);
    erased++;
  }
  return erased;
}
