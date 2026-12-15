import { Type } from 'typebox';
import { inScope, type Scope } from '../access.ts';
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import type { Db } from '../db/db.ts';
import type { Report } from '../ingest/parse.ts';
import type { Queue } from '../notify/queue.ts';

const STATUS = { OK: 'ok', WARN: 'warning', CRIT: 'critical' } as const;
type State = (typeof STATUS)[keyof typeof STATUS];
const Label = Type.Union([Type.Literal('OK'), Type.Literal('WARN'), Type.Literal('CRIT')]);
export const ReportSnapshot = Type.Object({
  key: Type.String(),
  plugin: Type.String(),
  title: Type.String(),
  category: Type.String(),
  status: Label,
  checkedAt: Type.Integer(),
  stale: Type.Boolean(),
  columns: Type.Array(Type.String()),
  rows: Type.Array(Type.Object({ cells: Type.Array(Type.String()), status: Label })),
});

type Table = Pick<Report, 'status' | 'columns' | 'rows'>;
type SnapshotRow = {
  id: number;
  key: string;
  plugin: string;
  title: string;
  category: string;
  interval: number;
  ts: number;
  state: State;
  snapshot: string;
};

export function createReportWriter(db: Db, queue: Queue) {
  const previous = db.prepare(
    'SELECT state, critical_in_incident FROM reports WHERE host_id = ? AND plugin = ? AND key = ?',
  );
  const save = db.prepare(
    `INSERT INTO reports (host_id, plugin, key, title, category, interval, ts, state, snapshot, critical_in_incident)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (host_id, plugin, key) DO UPDATE SET title = excluded.title,
       category = excluded.category, interval = excluded.interval, ts = excluded.ts,
       state = excluded.state, snapshot = excluded.snapshot,
       critical_in_incident = excluded.critical_in_incident
     WHERE excluded.ts > reports.ts RETURNING id`,
  );
  return (hostId: number, ts: number, report: Report) => {
    const { plugin, key, title, category, interval, status, columns, rows } = report;
    const state = STATUS[status];
    const before = previous.get(hostId, plugin, key) as
      | { state: State; critical_in_incident: number }
      | undefined;
    const from = before?.state ?? 'ok';
    const criticalInIncident = from === 'critical' || before?.critical_in_incident === 1;
    const saved = save.get(
      hostId,
      plugin,
      key,
      title,
      category,
      interval,
      ts,
      state,
      JSON.stringify({ status, columns, rows }),
      Number(state === 'critical' || (state === 'warning' && criticalInIncident)),
    ) as { id: number } | undefined;
    if (saved && state !== from) {
      queue.queueReport(
        hostId,
        { id: saved.id, title, category },
        ts,
        from,
        state,
        criticalInIncident,
      );
    }
  };
}

export function visibleReports(ctx: Ctx, hostId: number, scope: Scope) {
  const now = nowSec(ctx.clock);
  const snapshots = ctx.db
    .prepare('SELECT * FROM reports WHERE host_id = ? ORDER BY category, plugin, key')
    .all(hostId) as SnapshotRow[];
  return snapshots
    .filter((r) => inScope(scope, r.category))
    .map((r) => ({
      key: r.key,
      plugin: r.plugin,
      title: r.title,
      category: r.category,
      checkedAt: r.ts,
      stale: now - r.ts > Math.max(3 * r.interval, 60),
      ...(JSON.parse(r.snapshot) as Table),
    }));
}

export const reportState = (report: Pick<Report, 'status'>) => STATUS[report.status];
