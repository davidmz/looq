// A broken or hostile agent: whatever it sends, the Hub stays quick, bounded and sane.
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { fakeClock, testApp } from '../../test/helpers.ts';
import { createHost } from '../hosts/hosts.ts';
import { LIMITS, parse } from './parse.ts';

const T0 = 1793630000;
const HOUR = 3600;

async function setup(t: TestContext, env: Record<string, string> = {}) {
  const clock = fakeClock(T0 * 1000);
  const app = await testApp(t, { LOOQ_INGEST_BURST: '1000', ...env }, { clock });
  const { db } = app.ctx;
  const host = createHost(db, 'db1', T0);
  const send = (payload: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${host.token}`, 'content-type': 'text/plain' },
      payload,
    });
  const count = (table: string) =>
    (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { app, db, clock, host, send, count };
}

const messages = (body: string) => parse(body, T0).warnings.map((w) => w.message);

test('a megabyte of fields of one graph parses fast and keeps only the first 100', () => {
  let body = 'graph g\n';
  for (let i = 0; body.length < 1_000_000; i++) body += `f${i}.value ${i}\n`;
  const began = performance.now();
  const p = parse(body, T0);
  assert.ok(performance.now() - began < 1500, 'linear parsing');
  assert.equal(p.samples[0]?.graphs[0]?.fields.length, LIMITS.fieldsPerGraph);
  // one warning, not one per dropped line
  assert.equal(p.warnings.filter((w) => /more than 100 fields/.test(w.message)).length, 1);
});

test('ids over 100 characters are skipped, never truncated', () => {
  const long = 'a'.repeat(101);
  const ok = 'a'.repeat(100);
  const p = parse(`graph ${long}\nv.value 1\ngraph ${ok}\n${long}.value 1\n${ok}.value 2\n`, T0);
  assert.deepEqual(
    p.samples[0]?.graphs.map((g) => [g.key.length, g.fields.map((f) => f.value)]),
    [[100, [2]]],
  );
  assert.equal(p.warnings.length, 2);
});

test('long texts are cut or replaced, with a warning where the user would miss them', () => {
  const p = parse(
    [
      `@hostname ${'h'.repeat(300)}`,
      `@os_version ${'v'.repeat(300)}`,
      `@version ${'x'.repeat(300)}`,
      `@os ${'x'.repeat(300)}`,
      `@arch ${'x'.repeat(300)}`,
      'graph g',
      `title ${'t'.repeat(300)}`,
      `vlabel ${'v'.repeat(300)}`,
      `category ${'c'.repeat(33)}`,
      `v.label ${'l'.repeat(300)}`,
      'v.value 1',
    ].join('\n'),
    T0,
  );
  assert.deepEqual(
    [p.info.hostname, p.info.osVersion, p.info.version, p.info.os, p.info.arch].map(
      (s) => s?.length,
    ),
    [253, 200, 50, 50, 50],
  );
  const g = p.samples[0]?.graphs[0];
  assert.deepEqual(
    [g?.title.length, g?.vlabel.length, g?.category, g?.fields[0]?.label.length],
    [200, 50, 'other', 100],
  );
  assert.equal(p.warnings.length, 2, 'title and category');
});

test('a category of 32 characters is fine; cuts keep surrogate pairs whole', () => {
  const p = parse(`graph g\ncategory ${'c'.repeat(32)}\ntitle ${'😀'.repeat(300)}\nv.value 1`, T0);
  const g = p.samples[0]?.graphs[0];
  assert.equal(g?.category.length, 32);
  assert.equal([...(g?.title ?? '')].length, 200);
  assert.ok(!/[\ud800-\udbff]$/.test(g?.title ?? ''));
});

test('only the first 10 conditions of a level are applied', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `v.warning >${i}`);
  const p = parse(`graph g\n${lines.join('\n')}\nv.critical >100\nv.value 1`, T0);
  const f = p.samples[0]?.graphs[0]?.fields[0];
  assert.equal(f?.warning.length, LIMITS.conditions);
  assert.equal(f?.critical.length, 1);
  assert.equal(p.warnings.length, 2);
  assert.ok(messages(lines.join('\n')).every((m) => /conditions|outside/.test(m)));
});

test('values beyond 1e300 are U with a warning; 1e300 itself is kept', () => {
  const p = parse('graph g\na.value 1e300\nb.value -1e300\nc.value 1e301\nd.value 1e999', T0);
  assert.deepEqual(
    p.samples[0]?.graphs[0]?.fields.map((f) => f.value),
    [1e300, -1e300, null, null],
  );
  assert.equal(p.warnings.length, 2);
});

test('extreme numbers are stored finite', async (t) => {
  const { send, db } = await setup(t);
  const c = (ts: number, v: string) => `@ts ${ts}
graph g
n.type COUNTER
n.value ${v}
`;
  await send(c(T0, '0') + c(T0 + 10, '1e300'));
  await send(`@ts ${T0}
graph g
x.value 1e300
@ts ${T0 + 10}
graph g
x.value -1e300
`);
  const rows = db.prepare('SELECT value FROM samples ORDER BY value').all() as { value: number }[];
  assert.deepEqual(
    rows.map((r) => r.value),
    [-1e300, 1e299, 1e300],
  );
  assert.equal((await send('graph g\ny.value 1e301\n')).json().warnings.length, 1);
});

test('2000 graphs with a series limit of 5 create 5 graphs at most', async (t) => {
  const { send, count } = await setup(t, { LOOQ_MAX_SERIES: '5' });
  let body = '';
  for (let i = 0; i < 2000; i++) body += `graph g${i}\ntitle T\nv.value ${i}\n`;
  const res = await send(body);
  assert.equal(res.statusCode, 200);
  assert.equal(count('series'), 5);
  assert.equal(count('graphs'), 5);
  assert.ok(res.json().warnings.some((w: { message: string }) => /series limit/.test(w.message)));
});

test('samples from the far future or beyond raw retention are dropped with a warning', async (t) => {
  const { send, count, db, clock } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  const s = (ts: number, v: number) => `@ts ${ts}\ngraph g\nv.value ${v}\nv.critical >80\n`;
  const body = [
    s(T0 - 23.5 * HOUR, 1),
    s(T0 - 23 * HOUR, 2),
    s(T0 + 300, 3),
    s(T0 + 301, 4),
    s(T0 + 365 * 86_400, 5),
    s(1, 6),
  ].join('');
  const res = await send(body);
  assert.equal(res.json().accepted, 2);
  assert.deepEqual(
    res.json().warnings.map((w: { message: string }) => w.message),
    [
      '2 sample(s) more than 300 s ahead of the Hub clock dropped',
      // 24 h of raw retention less the margin of an hour
      '2 sample(s) older than 23 h dropped',
    ],
  );
  assert.equal(count('samples'), 2);
  // the future did not freeze judging, and last_seen did not move there
  clock.advance(100_000);
  await send(s(T0 + 350, 95));
  const row = db.prepare('SELECT state, last_seen FROM series').get() as {
    state: string;
    last_seen: number;
  };
  assert.equal(row.state, 'critical');
  assert.ok(row.last_seen <= T0 + 300);
});

test('the accepted age keeps a margin below raw retention', async () => {
  const { acceptRawSec } = await import('./ingest.ts');
  assert.equal(acceptRawSec(48), 47 * HOUR);
  assert.equal(acceptRawSec(1), 0.5 * HOUR);
});

test('a late sample older than raw retention does not rewrite a rollup', async (t) => {
  const { send, db, clock, app } = await setup(t);
  const { runRollups } = await import('../rollups/rollups.ts');
  await send(`@ts ${T0 - 20 * HOUR}\ngraph g\nv.value 1\n`);
  clock.advance(1000);
  runRollups(app.ctx);
  const dirtyBefore = (db.prepare('SELECT count(*) AS n FROM rollup_dirty').get() as { n: number })
    .n;
  await send(`@ts ${T0 - 40 * HOUR}\ngraph g\nv.value 99\n`);
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM rollup_dirty').get() as { n: number }).n,
    dirtyBefore,
  );
});
