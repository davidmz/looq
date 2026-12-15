// The latest stored value of a series and the maximum of the same sample, read from the
// database: for places that judge outside the ingest path (the alert list, notifications).
import type { StatementSync } from 'node:sqlite';
import type { Db } from '../db/db.ts';

export type CurrentSeries = {
  id: number;
  graph_id: number;
  max_spec: string | null;
  stack: number;
};
export type Current = { value: number | null; max: number | null };

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function createCurrent(db: Db): (s: CurrentSeries) => Current {
  let st: { latest: StatementSync; field: StatementSync; total: StatementSync } | undefined;
  return (s) => {
    st ??= {
      latest: db.prepare(
        'SELECT ts, value FROM samples WHERE series_id = ? ORDER BY ts DESC LIMIT 1',
      ),
      field: db.prepare(
        `SELECT m.value FROM samples m JOIN series x ON x.id = m.series_id
         WHERE x.graph_id = ? AND x.key = ? AND m.ts = ?`,
      ),
      total: db.prepare(
        `SELECT sum(m.value) AS v FROM samples m JOIN series x ON x.id = m.series_id
         WHERE x.graph_id = ? AND m.ts = ?`,
      ),
    };
    const last = st.latest.get(s.id) as { ts: number; value: number } | undefined;
    if (!last) return { value: null, max: null };
    let max: number | null = null;
    if (s.max_spec !== null && NUMBER.test(s.max_spec)) max = Number(s.max_spec);
    else if (s.max_spec !== null)
      max =
        (st.field.get(s.graph_id, s.max_spec, last.ts) as { value: number } | undefined)?.value ??
        null;
    else if (s.stack) max = (st.total.get(s.graph_id, last.ts) as { v: number | null }).v;
    return { value: last.value, max };
  };
}
