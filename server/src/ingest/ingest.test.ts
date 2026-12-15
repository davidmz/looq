import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fakeClock, tempDir, testApp } from '../../test/helpers.ts';
import { createHost } from '../hosts/hosts.ts';

const T0 = 1793630000;

async function setup(t: TestContext, env: Record<string, string> = {}, dir = tempDir()) {
  const clock = fakeClock(T0 * 1000);
  const app = await testApp(t, { LOOQ_DATA_DIR: dir, ...env }, { clock });
  const db = app.ctx.db;
  const host = createHost(db, 'db1', T0);
  const send = (payload: string, token = host.token) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain; charset=utf-8' },
      payload,
    });
  const all = <T>(sql: string, ...args: (string | number)[]) =>
    db
      .prepare(sql)
      .all(...args)
      .map((r) => ({ ...r })) as T[];
  const values = (key: string) =>
    all<{ ts: number; value: number }>(
      `SELECT ts, value FROM samples JOIN series s ON s.id = series_id
       JOIN graphs g ON g.id = s.graph_id WHERE g.key || '.' || s.key = ? ORDER BY ts`,
      key,
    ).map((r) => [r.ts, r.value]);
  return { app, db, clock, host, send, all, values };
}

const sample = (ts: number, lines: string) => `@ts ${ts}\n@plugin p\n${lines}\n`;

test('unknown, missing, revoked and deleted tokens get 401', async (t) => {
  const { app, db, host, send } = await setup(t);
  assert.equal((await send('v.value 1', 'nope')).statusCode, 401);
  const bare = await app.inject({ method: 'POST', url: '/api/v1/metrics', payload: 'v.value 1' });
  assert.equal(bare.statusCode, 401);
  assert.equal(bare.json().error.code, 'unauthorized');

  const other = createHost(db, 'db2', T0);
  db.prepare('UPDATE hosts SET token_hash = NULL WHERE id = ?').run(other.id);
  assert.equal((await send('v.value 1', other.token)).statusCode, 401);
  const gone = createHost(db, 'db3', T0);
  db.prepare('UPDATE hosts SET deleted_at = 1 WHERE id = ?').run(gone.id);
  assert.equal((await send('v.value 1', gone.token)).statusCode, 401);
  assert.equal((await send('graph g\nv.value 1', host.token)).statusCode, 200);
});

test('gauges are stored as is; a resend adds nothing', async (t) => {
  const { send, values } = await setup(t);
  const body =
    sample(T0, 'load.value 0.5') +
    sample(T0 + 10, 'load.value U') +
    sample(T0 + 20, 'load.value 2');
  const first = await send(body);
  assert.deepEqual(first.json(), { accepted: 2, warnings: [] });
  assert.deepEqual((await send(body)).json(), { accepted: 0, warnings: [] });
  assert.deepEqual(values('p.load'), [
    [T0, 0.5],
    [T0 + 20, 2],
  ]);
});

test('counters store the rate; no point after a reset, a long gap or out of order', async (t) => {
  const { send, values } = await setup(t);
  const c = (ts: number, v: number) => sample(ts, `n.type COUNTER\nn.value ${v}`);
  await send(c(T0, 100) + c(T0 + 10, 150) + c(T0 + 20, 250));
  await send(c(T0 + 15, 999)); // older than the previous value: ignored
  await send(c(T0 + 30, 10)); // reset
  await send(c(T0 + 40, 30));
  await send(c(T0 + 100, 90)); // gap of 60 s > 2 × 10 s
  await send(c(T0 + 110, 100));
  assert.deepEqual(values('p.n'), [
    [T0 + 10, 5],
    [T0 + 20, 10],
    [T0 + 40, 2],
    [T0 + 110, 1],
  ]);
});

test('share yes: rates are stored as shares of their sum in %', async (t) => {
  const { send, values } = await setup(t);
  // ticks of a virtual machine: the 10 s between samples hold 8 s of ticks, not 10
  const cpu = (ts: number, user: number, idle: number) =>
    sample(
      ts,
      `graph cpu
share yes
user.type COUNTER
user.value ${user}
idle.type COUNTER
idle.value ${idle}`,
    );
  await send(cpu(T0, 0, 0) + cpu(T0 + 10, 200, 600) + cpu(T0 + 20, 300, 1400));
  assert.deepEqual(values('cpu.user'), [
    [T0 + 10, 25],
    [T0 + 20, 11.11111111111111],
  ]);
  assert.deepEqual(values('cpu.idle'), [
    [T0 + 10, 75],
    [T0 + 20, 88.88888888888889],
  ]);
});

test('share yes: no share without every field, a rate and a positive sum', async (t) => {
  const { send, values } = await setup(t);
  const cpu = (ts: number, user: number, idle: number | null) =>
    sample(
      ts,
      `graph cpu
share yes
user.type COUNTER
user.value ${user}
` +
        (idle === null
          ? ''
          : `idle.type COUNTER
idle.value ${idle}`),
    );
  await send(cpu(T0, 0, 0)); // the first values have no rate
  await send(cpu(T0 + 10, 5, null)); // a field is missing: nothing to share
  await send(cpu(T0 + 20, 5, 0)); // the sum of the rates is not positive
  assert.deepEqual(values('cpu.user'), []);
  assert.deepEqual(values('cpu.idle'), []);
});

test('descriptions are written on change only and keep the series', async (t) => {
  const { send, all } = await setup(t);
  const desc = (title: string, label: string) =>
    sample(
      T0,
      `title ${title}\ncategory system\nbase 1024\nstack yes\ninterval 60\nv.label ${label}\nv.warning >80\nv.value 1`,
    );
  await send(desc('Memory', 'Used'));
  const before = all('SELECT * FROM series');
  await send(desc('Memory', 'Used'));
  assert.deepEqual(all('SELECT * FROM series'), before);
  await send(desc('RAM', 'In use'));
  assert.deepEqual(all('SELECT key, title, category, interval, base, stack FROM graphs'), [
    { key: 'p', title: 'RAM', category: 'system', interval: 60, base: 1024, stack: 1 },
  ]);
  const after = all<{ id: number; label: string; warning: string; critical: string }>(
    'SELECT id, label, warning, critical FROM series',
  );
  assert.deepEqual(after, [
    { id: (before[0] as { id: number }).id, label: 'In use', warning: '[">80"]', critical: '[]' },
  ]);
});

test('agent info, last_seen and clock skew', async (t) => {
  const { send, all, clock } = await setup(t);
  clock.set((T0 + 5) * 1000);
  await send(`@version 0.2.1\n@os linux\n@hostname db1\n${sample(T0, 'v.value 1')}`);
  const host = () =>
    all('SELECT hostname, agent_version, os, os_version, last_seen, clock_skew FROM hosts')[0];
  assert.deepEqual(host(), {
    hostname: 'db1',
    agent_version: '0.2.1',
    os: 'linux',
    os_version: null,
    last_seen: T0 + 5,
    clock_skew: 5,
  });
  // a buffered packet is late on purpose: the skew stays; missing info lines keep the values
  clock.set((T0 + 600) * 1000);
  await send(sample(T0 + 10, 'v.value 1') + sample(T0 + 20, 'v.value 1'));
  assert.deepEqual(host(), {
    hostname: 'db1',
    agent_version: '0.2.1',
    os: 'linux',
    os_version: null,
    last_seen: T0 + 600,
    clock_skew: 5,
  });
  // a live tick is several samples a few seconds apart (one per plugin): the newest gives the skew
  clock.set((T0 + 1000) * 1000);
  await send(sample(T0 + 995, 'v.value 1') + sample(T0 + 998, 'v.value 1'));
  assert.equal((host() as { clock_skew: number }).clock_skew, 2);
  // a bare @ts (agent --no-builtin, no plugin due) still keeps the host up
  clock.set((T0 + 1100) * 1000);
  assert.equal((await send(`@ts ${T0 + 1100}\n`)).statusCode, 200);
  assert.equal((host() as { last_seen: number }).last_seen, T0 + 1100);
});

test('last_seen of graphs and series moves in steps of a minute', async (t) => {
  const { send, all } = await setup(t);
  const seen = () =>
    all('SELECT g.last_seen AS g, s.last_seen AS s FROM graphs g JOIN series s')[0];
  await send(sample(T0, 'v.value 1'));
  await send(sample(T0 + 30, 'v.value 1'));
  assert.deepEqual(seen(), { g: T0, s: T0 });
  await send(sample(T0 + 60, 'v.value 1'));
  assert.deepEqual(seen(), { g: T0 + 60, s: T0 + 60 });
});

test('new series beyond the limit are rejected, known ones still accepted', async (t) => {
  const { send, values, all } = await setup(t, { LOOQ_MAX_SERIES: '2' });
  await send(sample(T0, 'a.value 1\nb.value 2'));
  const res = await send(sample(T0 + 10, 'a.value 3\nc.value 4\nd.value 5'));
  assert.equal(res.json().accepted, 1);
  assert.deepEqual(res.json().warnings, [
    {
      line: 0,
      message: 'series limit of 2 per host reached, new series such as p.c are rejected',
    },
  ]);
  assert.equal(all('SELECT * FROM series').length, 2);
  assert.deepEqual(values('p.a'), [
    [T0, 1],
    [T0 + 10, 3],
  ]);
});

test('warnings are answered and kept for the host page', async (t) => {
  const { app, send, host } = await setup(t);
  const res = await send(sample(T0, 'v.value 1\nv.colour red'));
  assert.deepEqual(res.json().warnings, [
    { line: 4, message: 'unknown field attribute "v.colour"' },
  ]);
  assert.deepEqual(app.ctx.ingest.warningsOf(host.id), {
    at: T0,
    items: [{ line: 4, message: 'unknown field attribute "v.colour"' }],
  });
});

test('a body that cannot be read is a 400 with the line; a large one a 413', async (t) => {
  const { send } = await setup(t, { LOOQ_MAX_BODY: '1024' });
  const bad = await send('@ts 1\nv.value 1\n@ts later\n');
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(bad.json().error, {
    code: 'parse_error',
    message: 'Line 3: @ts must be unix seconds',
    details: [{ line: 3 }],
  });
  assert.equal((await send(`graph g\n${'v.value 1\n'.repeat(200)}`)).statusCode, 413);
});

test('too many requests get 429 with Retry-After until the bucket refills', async (t) => {
  const { send, clock } = await setup(t, { LOOQ_INGEST_BURST: '2', LOOQ_INGEST_RATE: '1' });
  assert.equal((await send(sample(T0, 'v.value 1'))).statusCode, 200);
  assert.equal((await send(sample(T0 + 1, 'v.value 1'))).statusCode, 200);
  const limited = await send(sample(T0 + 2, 'v.value 1'));
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '1');
  clock.advance(1000);
  assert.equal((await send(sample(T0 + 3, 'v.value 1'))).statusCode, 200);
});

test('after a restart the cache is rebuilt from the database', async (t) => {
  const dir = tempDir();
  const first = await setup(t, {}, dir);
  const c = (ts: number, v: number) => sample(ts, `n.type COUNTER\nn.value ${v}\ng.value 1`);
  await first.send(c(T0, 0) + c(T0 + 10, 10));
  await first.app.close();

  const app = await testApp(t, { LOOQ_DATA_DIR: dir }, { clock: first.clock });
  const send = (payload: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${first.host.token}`, 'content-type': 'text/plain' },
      payload,
    });
  // the counter loses one point (its previous value lived in memory), nothing is duplicated
  assert.deepEqual((await send(c(T0 + 20, 20))).json(), { accepted: 1, warnings: [] });
  assert.deepEqual((await send(c(T0 + 30, 30))).json(), { accepted: 2, warnings: [] });
  const count = app.ctx.db.prepare('SELECT count(*) AS n FROM series').get() as { n: number };
  assert.equal(count.n, 2);
});

test('source IP is recorded, normalized and updated only when it changes', async (t) => {
  const { app, host, all } = await setup(t, { LOOQ_TRUST_PROXY: '1' });
  const post = (opts: { remoteAddress?: string; xff?: string }) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      remoteAddress: opts.remoteAddress,
      headers: {
        authorization: `Bearer ${host.token}`,
        'content-type': 'text/plain; charset=utf-8',
        ...(opts.xff ? { 'x-forwarded-for': opts.xff } : {}),
      },
      payload: sample(T0, 'v.value 1'),
    });
  const storedIp = () => all<{ ip: string | null }>('SELECT ip FROM hosts')[0]?.ip ?? null;

  assert.equal(storedIp(), null);
  assert.equal((await post({ remoteAddress: '::ffff:203.0.113.10' })).statusCode, 200);
  assert.equal(storedIp(), '203.0.113.10');

  assert.equal(
    (await post({ remoteAddress: '127.0.0.1', xff: '198.51.100.42, 10.0.0.1' })).statusCode,
    200,
  );
  // With 1 trusted proxy, Fastify picks the rightmost forwarded entry added by our proxy.
  assert.equal(storedIp(), '10.0.0.1');

  assert.equal((await post({ remoteAddress: '127.0.0.1', xff: '2001:db8::7' })).statusCode, 200);
  assert.equal(storedIp(), '2001:db8::7');
});

test('the Go agent output for linux is accepted as a whole', async (t) => {
  const { send, all } = await setup(t);
  const golden = join(import.meta.dirname, '../../../agent/internal/builtin/testdata/linux.golden');
  const body = readFileSync(golden, 'utf8').replace('@ts 0', `@ts ${T0}`);
  const res = await send(body);
  const gauges = all<{ n: number }>("SELECT count(*) AS n FROM series WHERE type = 'GAUGE'")[0];
  // counters have no point on their first value
  assert.deepEqual(res.json(), { accepted: gauges?.n, warnings: [] });
  assert.equal(all('SELECT * FROM graphs').length, (body.match(/^graph /gm) ?? []).length);
});
