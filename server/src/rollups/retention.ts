// Retention (ARCHITECTURE §6.6): old rows go per series through the primary key. A level is
// never cut past the watermark of the level computed from it, so nothing is lost unrolled.
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import { tx } from '../db/db.ts';
import { watermark } from './rollups.ts';

export function runRetention(ctx: Ctx): number {
  const { db, config } = ctx;
  const now = nowSec(ctx.clock);
  const levels = [
    { table: 'samples', keep: config.retainRawHours * 3600, rolledBy: '5m' },
    { table: 'rollup_5m', keep: config.retain5mDays * 86_400, rolledBy: '1h' },
    { table: 'rollup_1h', keep: config.retain1hDays * 86_400, rolledBy: '1d' },
    { table: 'rollup_1d', keep: config.retain1dDays * 86_400, rolledBy: null },
  ];
  const seriesIds = (db.prepare('SELECT id FROM series').all() as { id: number }[]).map(
    (r) => r.id,
  );
  let deleted = 0;
  for (const level of levels) {
    if (level.keep === 0) continue;
    let cutoff = now - level.keep;
    if (level.rolledBy) cutoff = Math.min(cutoff, watermark(db, level.rolledBy) ?? 0);
    const stmt = db.prepare(`DELETE FROM ${level.table} WHERE series_id = ? AND ts < ?`);
    tx(db, () => {
      for (const id of seriesIds) deleted += Number(stmt.run(id, cutoff).changes);
    });
  }
  return deleted;
}
