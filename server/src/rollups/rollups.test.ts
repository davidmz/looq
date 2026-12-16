import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { fakeClock, loginAs, testApp } from '../../test/helpers.ts';
import { tableFor } from '../graphs/data.ts';
import { createHost } from '../hosts/hosts.ts';
import { runRetention } from './retention.ts';
import { GRACE, MAX_INTERVALS, runRollups, watermark } from './rollups.ts';

const HOUR = 3600;
const DAY = 86_400;
/** A day boundary in UTC. */
const D = Math.floor(1793630000 / DAY) * DAY;

async function setup(t: TestContext, env: Record<string, string> = {}) {
  const clock = fakeClock(D * 1000);
  const app = await testApp(t, env, { clock });
  const { db } = app.ctx;
  const host = createHost(db, 'db1', D);
  const send = (body: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${host.token}`, 'content-type': 'text/plain' },
      payload: body,
    });
  await send(`@ts ${D}\ngraph g\nv.value 0\n`);
  const seriesId = (db.prepare('SELECT id FROM series').get() as { id: number }).id;
  /** Samples every 10 s in [from, to): the value is the number of the sample since D. */
  const fill = (from: number, to: number) => {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO samples (series_id, ts, value) VALUES (?, ?, ?)',
    );
    db.exec('BEGIN');
    for (let ts = from; ts < to; ts += 10) insert.run(seriesId, ts, (ts - D) / 10);
    db.exec('COMMIT');
  };
  const rows = (table: string) =>
    (
      db.prepare(`SELECT ts, min, max, sum, count FROM ${table} ORDER BY ts`).all() as Record<
        string,
        number
      >[]
    ).map((r) => ({ ...r }));
  const count = (table: string) =>
    (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  const run = (at: number) => {
    clock.set(at * 1000);
    runRollups(app.ctx);
  };
  return { app, db, host, send, fill, rows, count, run };
}

/** Rollup of n samples numbered from first: min, max, sum, count. */
const agg = (ts: number, first: number, n: number) => ({
  ts,
  min: first,
  max: first + n - 1,
  sum: (n * (2 * first + n - 1)) / 2,
  count: n,
});

test('the chain rolls closed intervals up, each level after the one below', async (t) => {
  const { db, fill, rows, run } = await setup(t);
  fill(D, D + 2 * HOUR);
  run(D + 2 * HOUR + GRACE - 1);
  // the last interval is not closed yet: GRACE after its end
  assert.equal(rows('rollup_5m').length, 23);
  assert.equal(watermark(db, '5m'), D + 2 * HOUR - 300);
  assert.deepEqual(rows('rollup_1h'), [agg(D, 0, 360)]);

  run(D + 2 * HOUR + GRACE);
  const five = rows('rollup_5m');
  assert.equal(five.length, 24);
  assert.deepEqual(five[0], agg(D, 0, 30));
  assert.deepEqual(five[23], agg(D + 23 * 300, 690, 30));
  assert.deepEqual(rows('rollup_1h'), [agg(D, 0, 360), agg(D + HOUR, 360, 360)]);
  // the day is not over
  assert.deepEqual(rows('rollup_1d'), []);
  assert.equal(watermark(db, '1d'), D);

  // a second run changes nothing
  run(D + 2 * HOUR + GRACE);
  assert.deepEqual(rows('rollup_5m'), five);
});

test('catching up goes in portions; a finished day becomes a 1d row', async (t) => {
  const { db, fill, rows, run } = await setup(t, { LOOQ_RETAIN_RAW_HOURS: '48' });
  fill(D, D + DAY + HOUR);
  run(D + DAY + HOUR + GRACE);
  assert.equal(watermark(db, '5m'), D + MAX_INTERVALS * 300);
  assert.equal(watermark(db, '1h'), D + DAY);
  assert.deepEqual(rows('rollup_1d'), [agg(D, 0, 8640)]);
  run(D + DAY + HOUR + GRACE);
  assert.equal(watermark(db, '5m'), D + DAY + HOUR);
  assert.equal(watermark(db, '1h'), D + DAY + HOUR);
});

test('a late sample recomputes its intervals on every rolled level', async (t) => {
  const { fill, rows, send, count, run } = await setup(t);
  fill(D, D + 2 * HOUR);
  run(D + 2 * HOUR + GRACE);
  const res = await send(`@ts ${D + 15}\ngraph g\nv.value 1000\n`);
  assert.equal(res.json().accepted, 1);
  assert.equal(count('rollup_dirty'), 1);
  run(D + 2 * HOUR + GRACE);
  assert.deepEqual(rows('rollup_5m')[0], { ts: D, min: 0, max: 1000, sum: 435 + 1000, count: 31 });
  assert.deepEqual(rows('rollup_1h')[0], {
    ts: D,
    min: 0,
    max: 1000,
    sum: agg(D, 0, 360).sum + 1000,
    count: 361,
  });
  assert.equal(count('rollup_dirty'), 0);
  // a resend of an existing sample marks nothing
  await send(`@ts ${D + 20}\ngraph g\nv.value 5\n`);
  assert.equal(count('rollup_dirty'), 0);
});

test('nothing to roll up leaves no watermark', async (t) => {
  const app = await testApp(t);
  runRollups(app.ctx);
  assert.equal(watermark(app.ctx.db, '5m'), null);
});

test('a missing watermark starts within the retention of the raw samples', async (t) => {
  const { db, run } = await setup(t);
  db.prepare('UPDATE samples SET ts = 1').run();
  run(D + 20);
  // it began 24 h back (not at ts 1) and moved up to the closed interval before D + 20 - GRACE
  assert.equal(watermark(db, '5m'), D - 300);
});

test('retention cuts old rows but never past the watermark above', async (t) => {
  const { db, fill, count, run, app } = await setup(t, { LOOQ_RETAIN_RAW_HOURS: '1' });
  run(D + 20); // the watermark starts at the first sample
  fill(D, D + 3 * HOUR);
  app.ctx.clock.now = () => (D + 3 * HOUR + GRACE) * 1000;
  // not rolled up yet: nothing goes
  assert.equal(runRetention(app.ctx), 0);
  run(D + 3 * HOUR + GRACE);
  runRetention(app.ctx);
  const left = db.prepare('SELECT min(ts) AS ts FROM samples').get() as { ts: number };
  assert.equal(left.ts, D + 2 * HOUR + GRACE);
  assert.equal(count('rollup_5m'), 36);
  assert.equal(count('rollup_1h'), 3);
});

test('retention keeps rollups for their own periods; 0 keeps forever', async (t) => {
  const { fill, count, run, app } = await setup(t, {
    LOOQ_RETAIN_RAW_HOURS: '1',
    LOOQ_RETAIN_5M_DAYS: '1',
  });
  run(D + 20);
  fill(D, D + 2 * DAY);
  for (let i = 0; i < 2; i++) run(D + DAY + GRACE);
  for (let i = 0; i < 2; i++) run(D + 2 * DAY + GRACE);
  app.ctx.clock.now = () => (D + 200 * DAY) * 1000;
  runRetention(app.ctx);
  // 5m goes up to the 1h watermark; 1h (1 year) and 1d (forever) stay
  assert.equal(count('rollup_5m'), 0);
  assert.equal(count('rollup_1h'), 48);
  assert.equal(count('rollup_1d'), 2);
});

test('data picks the table by range', async (t) => {
  const { app, fill, run, host } = await setup(t);
  run(D + 20); // establish watermarks at D before advancing past 24 h raw retention
  fill(D, D + DAY + 2 * HOUR);
  for (let i = 0; i < 3; i++) run(D + DAY + 2 * HOUR + GRACE);
  const admin = await loginAs(app, 'admin');
  const get = async (from: number, to: number) =>
    (await admin.get(`/hosts/${host.publicId}/data?graph=g&from=${from}&to=${to}`)).json()
      .graphs[0];

  // D + DAY + 2 * HOUR is past default 24 h raw retention for D: zoom on the recent hour stays raw
  const raw = await get(D + DAY + HOUR, D + DAY + 2 * HOUR);
  assert.deepEqual([raw.step, raw.series[0].points.length], [10, 360]);
  // a narrow zoom older than raw retention falls back to rollup_5m instead of returning empty
  const fallback5m = await get(D, D + HOUR);
  assert.deepEqual([fallback5m.step, fallback5m.series[0].points.length], [300, 13]);
  const five = await get(D + 100, D + DAY);
  // the interval holding `from` counts
  assert.deepEqual(five.series[0].points[0], [D, 0, 14.5, 29]);
  assert.deepEqual([five.step, five.series[0].points.length], [300, 289]);
  const hourly = await get(D, D + 10 * DAY);
  assert.deepEqual([hourly.step, hourly.series[0].points.length], [3600, 26]);
  assert.deepEqual(hourly.series[0].points[0], [D, 0, 179.5, 359]);
  const daily = await get(D - 100 * DAY, D + DAY);
  assert.deepEqual(daily.series[0].points, [[D, 0, 4319.5, 8639]]);
});

test('tableFor keeps ranges under about a thousand points and falls back past retention', () => {
  assert.equal(tableFor(3 * HOUR).table, 'samples');
  assert.equal(tableFor(3 * HOUR + 1).table, 'rollup_5m');
  assert.equal(tableFor(3.5 * DAY).table, 'rollup_5m');
  assert.equal(tableFor(3.5 * DAY + 1).table, 'rollup_1h');
  assert.equal(tableFor(42 * DAY).table, 'rollup_1h');
  assert.equal(tableFor(42 * DAY + 1).table, 'rollup_1d');
  for (const range of [3 * HOUR + 1, 3.5 * DAY, 42 * DAY]) {
    const { step } = tableFor(range);
    assert.ok(range / (step as number) <= 1008, String(range));
  }

  const config = { retainRawHours: 24, retain5mDays: 30, retain1hDays: 365 };
  const now = D + 500 * DAY;
  assert.equal(tableFor(HOUR, { from: now - 12 * HOUR, now, config }).table, 'samples');
  assert.equal(tableFor(HOUR, { from: now - 48 * HOUR, now, config }).table, 'rollup_5m');
  assert.equal(tableFor(HOUR, { from: now - 40 * DAY, now, config }).table, 'rollup_1h');
  assert.equal(tableFor(HOUR, { from: now - 400 * DAY, now, config }).table, 'rollup_1d');
  assert.equal(
    tableFor(HOUR, { from: now - 400 * DAY, now, config: { ...config, retainRawHours: 0 } }).table,
    'samples',
    '0 means keep forever: no fallback',
  );
});
