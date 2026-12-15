import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { fakeClock, loginAs, tempDir, testApp } from '../../test/helpers.ts';

const T = 1793630000;

const disk = (used: number | 'U', free?: number) =>
  `graph disk\ncategory disk\nused.value ${used}\nused.warning >80\nused.critical >90\n${
    free === undefined ? '' : `free.value ${free}\n`
  }`;
const load = 'graph load\ncategory system\nload1.value 1\nload1.critical >50\n';

async function setup(t: TestContext, env: Record<string, string> = {}, dir = tempDir()) {
  const clock = fakeClock(T * 1000);
  const app = await testApp(t, { LOOQ_DATA_DIR: dir, ...env }, { clock });
  const admin = await loginAs(app, 'admin');
  const { host, token } = (await admin.post('/hosts', { name: 'db1' })).json();
  /** A live packet: agent and hub clocks agree. */
  const send = async (ts: number, body: string, agentTs = ts) => {
    clock.set(ts * 1000);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      payload: `@ts ${agentTs}\n${body}`,
    });
    assert.equal(res.statusCode, 200, res.body);
  };
  const tick = (ts: number) => {
    clock.set(ts * 1000);
    app.ctx.states.tick();
  };
  const state = (key: string) =>
    (
      app.ctx.db
        .prepare(
          `SELECT s.state FROM series s JOIN graphs g ON g.id = s.graph_id WHERE g.key || '.' || s.key = ?`,
        )
        .get(key) as { state: string }
    ).state;
  const events = () =>
    app.ctx.db
      .prepare(
        `SELECT s.key AS field, from_state AS "from", to_state AS "to", value, condition, ts
         FROM alert_events e LEFT JOIN series s ON s.id = e.series_id ORDER BY e.id`,
      )
      .all()
      .map((r) => ({ ...r }));
  return { app, clock, admin, host, token, send, tick, state, events, h: `/hosts/${host.id}` };
}

test('a new state counts after holding for the delay; flapping resets it', async (t) => {
  const { send, tick, state, events } = await setup(t);
  await send(T, disk(50));
  await send(T + 10, disk(85));
  await send(T + 20, disk(85));
  tick(T + 35);
  assert.equal(state('disk.used'), 'ok');
  await send(T + 40, disk(85));
  assert.equal(state('disk.used'), 'warning');
  assert.deepEqual(events(), [
    { field: 'used', from: 'ok', to: 'warning', value: 85, condition: '>80', ts: T + 40 },
  ]);

  // a short dip back to ok does not count; a slow series commits on the loop
  await send(T + 50, disk(50));
  await send(T + 60, disk(95));
  tick(T + 89);
  assert.equal(state('disk.used'), 'warning');
  tick(T + 90);
  assert.equal(state('disk.used'), 'critical');
  assert.deepEqual(events().at(-1), {
    field: 'used',
    from: 'warning',
    to: 'critical',
    value: 95,
    condition: '>90',
    ts: T + 90,
  });
});

test('only the freshest sample judges; U is unknown; unwatched series have no events', async (t) => {
  const { send, state, events } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  await send(T, disk(50, 10));
  // an old sample from the agent buffer is stored but changes nothing
  await send(T + 10, disk(99, 10), T - 100);
  assert.equal(state('disk.used'), 'ok');
  await send(T + 20, disk('U', 10));
  assert.equal(state('disk.used'), 'unknown');
  assert.deepEqual(events(), [
    { field: 'used', from: 'ok', to: 'unknown', value: null, condition: null, ts: T + 20 },
  ]);
  await send(T + 30, 'graph disk\nfree.value U\n');
  assert.equal(state('disk.free'), 'unknown');
  assert.equal(events().length, 1);
});

test('a silent series becomes unknown while its host is up', async (t) => {
  const { send, tick, state, events } = await setup(t);
  await send(T, disk(50, 10) + load);
  for (let ts = T + 10; ts <= T + 100; ts += 10) await send(ts, load);
  // silent since T: after max(3 × 10, 60) s, then the delay
  tick(T + 60);
  tick(T + 89);
  assert.equal(state('disk.used'), 'ok');
  tick(T + 100);
  assert.equal(state('disk.used'), 'unknown');
  assert.equal(state('disk.free'), 'unknown');
  assert.equal(state('load.load1'), 'ok');
  assert.deepEqual(
    events().map((e) => [e.field, e.to]),
    [['used', 'unknown']],
  );
});

test('a host without packets goes down, and its series raise nothing meanwhile', async (t) => {
  const { app, send, tick, state, events } = await setup(t);
  await send(T, disk(50));
  tick(T + 120);
  assert.equal(events().length, 0);
  tick(T + 121);
  assert.deepEqual(events(), [
    { field: null, from: 'up', to: 'down', value: null, condition: null, ts: T + 121 },
  ]);
  tick(T + 1000);
  assert.equal(state('disk.used'), 'ok');
  const host = () =>
    app.ctx.db.prepare('SELECT state, state_since FROM hosts').get() as Record<string, unknown>;
  assert.deepEqual({ ...host() }, { state: 'down', state_since: T + 121 });
  await send(T + 1010, disk(50));
  assert.deepEqual(events().at(-1), {
    field: null,
    from: 'down',
    to: 'up',
    value: null,
    condition: null,
    ts: T + 1010,
  });
});

test('after a hub restart or VACUUM, silence counts from then', async (t) => {
  const dir = tempDir();
  const first = await setup(t, {}, dir);
  await first.send(T, disk(50));
  await first.app.close();

  const clock = fakeClock((T + 600) * 1000);
  const app = await testApp(t, { LOOQ_DATA_DIR: dir }, { clock });
  const tick = (ts: number) => {
    clock.set(ts * 1000);
    app.ctx.states.tick();
  };
  const count = () =>
    (app.ctx.db.prepare('SELECT count(*) AS n FROM alert_events').get() as { n: number }).n;
  tick(T + 600 + 60);
  tick(T + 600 + 120);
  assert.equal(count(), 0);
  tick(T + 600 + 121);
  assert.equal(count(), 1); // down, counted from the start
  app.ctx.states.resume();
});

test('archived hosts and hidden graphs take no part in states', async (t) => {
  const { admin, send, tick, state, events, h } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  await send(T, disk(50) + load);
  await admin.patch(`${h}/graphs/load`, { hidden: true });
  await send(T + 10, `${disk(50)}graph load\nload1.value 99\n`);
  assert.equal(state('load.load1'), 'ok');

  const v = (await admin.get(h)).json().version;
  await admin.patch(h, { archived: true }, { 'if-match': `"${v}"` });
  await send(T + 20, disk(99));
  assert.equal(state('disk.used'), 'ok');
  tick(T + 1000);
  assert.deepEqual(events(), []);
});

test('alerts, statuses and events stay within the user scope', async (t) => {
  const { app, admin, send, tick, h } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  const user = await loginAs(app);
  await admin.put(`${h}/access/${user.id}`, { categories: ['system'] });
  await send(T, disk(95, 10) + load);
  await send(T + 10, `${disk(95)}${load}`);

  const alerts = (await admin.get('/alerts')).json();
  assert.deepEqual(alerts.hosts, []);
  assert.deepEqual(
    alerts.series.map((s: { field: { key: string }; state: string; condition: string }) => [
      s.field.key,
      s.state,
      s.condition,
    ]),
    [['used', 'critical', '>90']],
  );
  // the graph's unit label and base come along, so a value is shown as on the chart
  assert.equal(alerts.series[0].graph.base, 1000);
  assert.equal(typeof alerts.series[0].graph.vlabel, 'string');
  assert.deepEqual((await user.get('/alerts')).json(), { hosts: [], series: [] });

  const statusOf = async (c: typeof admin) =>
    (await c.get('/hosts')).json().items.map((x: { status: string }) => x.status);
  assert.deepEqual(await statusOf(admin), ['critical']);
  // the host does not turn red for a closed category
  assert.deepEqual(await statusOf(user), ['ok']);
  const page = (await admin.get(h)).json();
  assert.deepEqual(
    page.categories.map((c: { key: string; status: string }) => [c.key, c.status]),
    [
      ['disk', 'critical'],
      ['system', 'ok'],
    ],
  );

  tick(T + 200); // the host goes down
  assert.equal((await user.get('/alerts')).json().hosts.length, 1);
  assert.deepEqual(await statusOf(user), ['down']);

  const r0 = await admin.get('/events');
  const all = r0.json();
  assert.deepEqual(
    all.items.map((e: { to: string; field: { key: string } | null }) => [
      e.to,
      e.field?.key ?? null,
    ]),
    [
      ['down', null],
      ['critical', 'used'],
    ],
  );
  const mine = (await user.get(`/events?host=${(await admin.get(h)).json().id}`)).json();
  assert.deepEqual(
    mine.items.map((e: { to: string }) => e.to),
    ['down'],
  );
  assert.equal((await admin.get('/events?limit=1&offset=1')).json().items[0].to, 'critical');
  assert.equal((await admin.get('/events?limit=1')).json().total, 2);
  assert.equal((await user.get('/events?host=nope')).statusCode, 404);
});

test('data carries the bands of alert states in range', async (t) => {
  const { admin, send, h } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  await send(T, disk(95));
  await send(T + 10, disk(50));
  await send(T + 20, disk(85));
  const data = await admin.get(`${h}/data?graph=disk&from=${T}&to=${T + 30}`);
  assert.deepEqual(data.json().graphs[0].alerts, [
    { field: 'used', state: 'critical', from: T, to: T + 10 },
    { field: 'used', state: 'warning', from: T + 20, to: null },
  ]);
  const later = await admin.get(`${h}/data?graph=disk&from=${T + 15}&to=${T + 30}`);
  assert.deepEqual(
    later.json().graphs[0].alerts.map((a: { state: string }) => a.state),
    ['warning'],
  );
});

test('a series that flaps gets at most LOOQ_SERIES_EVENTS_PER_HOUR events, then one journal row', async (t) => {
  const { app, send, state, events } = await setup(t, {
    LOOQ_ALERT_DELAY_SEC: '0',
    LOOQ_SERIES_EVENTS_PER_HOUR: '3',
  });
  for (let i = 0; i < 20; i++) await send(T + i * 10, disk(i % 2 ? 50 : 95));
  assert.equal(events().length, 3);
  assert.equal(state('disk.used'), 'ok', 'the state still follows the value');
  const journal = (kind: string) =>
    app.ctx.db.prepare('SELECT count(*) AS n FROM system_events WHERE kind = ?').get(kind) as {
      n: number;
    };
  assert.equal(journal('series.events_throttled').n, 1);
  const queued = app.ctx.db.prepare('SELECT count(*) AS n FROM outbox').get() as { n: number };
  assert.ok(queued.n <= 3 * 10, 'nothing queued beyond the events');

  // an hour later events flow again
  await send(T + 4000, disk(95));
  assert.equal(events().length, 4);
});

test('after an outage a slow series gets its own period to report again', async (t) => {
  const { send, tick, state } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  const slow = 'graph slow\ncategory disk\ninterval 300\ns.value 1\ns.critical >50\n';
  await send(T, slow + load);
  tick(T + 200); // the host is down
  await send(T + 1200, load); // and back; the slow series has not reported yet
  tick(T + 1210);
  assert.equal(state('slow.s'), 'ok');
  tick(T + 1200 + 899);
  assert.equal(state('slow.s'), 'ok');
});

test('removing the thresholds of a critical series closes its problem with an event', async (t) => {
  const { send, state, events } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  await send(T, disk(95));
  assert.equal(state('disk.used'), 'critical');
  await send(T + 10, 'graph disk\ncategory disk\nused.value 95\n');
  assert.equal(state('disk.used'), 'ok');
  assert.deepEqual(
    events().map((e) => [e.from, e.to]),
    [
      ['ok', 'critical'],
      ['critical', 'ok'],
    ],
  );
  // an unwatched series stays quiet afterwards
  await send(T + 20, 'graph disk\ncategory disk\nused.value U\n');
  await send(T + 30, 'graph disk\ncategory disk\nused.value 1\n');
  assert.equal(events().length, 2);
});

test('thresholds added to an unknown series make no recovery event without a prior alert', async (t) => {
  const { send, state, events } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  await send(T, 'graph disk\ncategory disk\nused.value U\n');
  assert.equal(state('disk.used'), 'unknown');
  await send(T + 10, disk(50));
  assert.equal(state('disk.used'), 'ok');
  assert.deepEqual(events(), []);
  // from here on it is watched like any other
  await send(T + 20, disk(95));
  await send(T + 30, disk(50));
  assert.deepEqual(
    events().map((e) => e.to),
    ['critical', 'ok'],
  );
});

const used = (v: number, extra = '') => `graph commit\ncategory system\nused.value ${v}\n${extra}`;

test('% is judged against the max of the same sample: a field, a stack total, none', async (t) => {
  const { send, state, events } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  // field reference: the limit moves with the swap file, the share follows it
  const commit = (u: number, limit: number) =>
    used(u, `used.max limit\nused.warning >80%\nused.critical >=95%\nlimit.value ${limit}\n`);
  await send(T, commit(70, 100));
  assert.equal(state('commit.used'), 'ok');
  await send(T + 10, commit(70, 80));
  assert.equal(state('commit.used'), 'warning');
  await send(T + 20, commit(70, 200));
  assert.equal(state('commit.used'), 'ok');
  await send(T + 30, commit(96, 100));
  assert.equal(state('commit.used'), 'critical');
  assert.equal(events().at(-1)?.condition, '>=95%');
  // a limit of zero is no max: the % conditions judge nothing
  await send(T + 40, commit(96, 0));
  assert.equal(state('commit.used'), 'ok');

  // stack total: used 90 of 90 + 10
  const mem = (u: number, a: number) =>
    `graph memory\ncategory system\nstack yes\nused.value ${u}\nused.warning >80%\navailable.value ${a}\n`;
  await send(T + 50, mem(50, 50));
  assert.equal(state('memory.used'), 'ok');
  await send(T + 60, mem(90, 10));
  assert.equal(state('memory.used'), 'warning');
  assert.deepEqual(events().at(-1), {
    field: 'used',
    from: 'ok',
    to: 'warning',
    value: 90,
    condition: '>80%',
    ts: T + 60,
  });

  // a number max; and without a max a % condition from the plugin is dropped, the unit one stays
  await send(T + 70, used(60, 'used.max 100\nused.warning >50%\n'));
  assert.equal(state('commit.used'), 'warning');
  await send(T + 80, used(60, 'used.warning >50%\nused.critical >50Mi\n'));
  assert.equal(state('commit.used'), 'ok');
  await send(T + 90, used(60e6, 'used.critical >50M\n'));
  assert.equal(state('commit.used'), 'critical');
  assert.equal(events().at(-1)?.condition, '>50M');
});

test('/alerts shows the condition in force now, not the one that started the state', async (t) => {
  const { admin, send, state, h } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  await send(T, used(103, 'used.max 200\nused.warning >50\n'));
  assert.equal(state('commit.used'), 'warning');
  const reason = async () => {
    const s = (await admin.get('/alerts')).json().series[0];
    return s && [s.value, s.condition];
  };
  assert.deepEqual(await reason(), [103, '>50']);

  let version = (await admin.get(`${h}/graphs/commit`)).json().fields[0].version as number;
  const set = async (warning: string[]) => {
    const res = await admin.patch(
      `${h}/graphs/commit/fields/used`,
      { warning },
      { 'if-match': `"${version}"` },
    );
    version++;
    return res;
  };
  // still firing, a different condition: the reason follows the override at once
  assert.equal((await set(['>85', '>40%'])).statusCode, 200);
  assert.deepEqual(await reason(), [103, '>85']);
  // 40% of the latest max (200) is 80: 103 is above it
  assert.equal((await set(['>40%'])).statusCode, 200);
  assert.deepEqual(await reason(), [103, '>40%']);
  // 60% of 200 is 120: nothing matches now, the series is judged again and the alert is gone
  assert.equal((await set(['>60%'])).statusCode, 200);
  assert.equal(state('commit.used'), 'ok');
  assert.equal(await reason(), undefined);
});

test('editing thresholds judges the last value at once, without the delay', async (t) => {
  const { admin, send, tick, state, events, h } = await setup(t);
  await send(T, used(70, 'used.max 100\nused.warning >50\n'));
  tick(T + 30);
  assert.equal(state('commit.used'), 'warning');

  let version = (await admin.get(`${h}/graphs/commit`)).json().fields[0].version as number;
  const set = async (warning: string[] | null) => {
    const res = await admin.patch(
      `${h}/graphs/commit/fields/used`,
      { warning },
      { 'if-match': `"${version++}"` },
    );
    assert.equal(res.statusCode, 200, res.body);
  };
  await set(['>80%']);
  assert.equal(state('commit.used'), 'ok');
  await set(['>60%']);
  assert.equal(state('commit.used'), 'warning');
  assert.deepEqual(
    events().map((e) => [e.to, e.condition]),
    [
      ['warning', '>50'],
      ['ok', null],
      ['warning', '>60%'],
    ],
  );
  // a pending change left by a sample is dropped when the edit agrees with the state now
  await send(T + 40, used(40, 'used.max 100\nused.warning >50\n'));
  await set(['>30%']);
  tick(T + 100);
  assert.equal(state('commit.used'), 'warning');
});

test('/alerts reads a field-reference max and a stack total from the latest sample', async (t) => {
  const { admin, send } = await setup(t, { LOOQ_ALERT_DELAY_SEC: '0' });
  await send(T, used(90, 'used.max limit\nused.warning >80%\nlimit.value 100\n'));
  await send(
    T + 10,
    'graph memory\ncategory system\nstack yes\nused.value 90\nused.critical >=85%\navailable.value 10\n',
  );
  const got = (await admin.get('/alerts'))
    .json()
    .series.map((s: { graph: { key: string }; value: number; condition: string }) => [
      s.graph.key,
      s.value,
      s.condition,
    ]);
  assert.deepEqual(got.sort(), [
    ['commit', 90, '>80%'],
    ['memory', 90, '>=85%'],
  ]);
});

test('host status is not unknown when only some graph series are unknown', async (t) => {
  const { admin, send, tick } = await setup(t);
  // A graph with two series: both active → host status ok
  await send(
    T,
    'graph docker_cpu\ncategory docker\ninterval 10\ncontainer1.value 10\ncontainer2.value 20\n',
  );
  const hostStatus = async () => (await admin.get('/hosts')).json().items[0].status;
  assert.equal(await hostStatus(), 'ok');

  // After 60s, one container stops reporting
  tick(T + 100);
  await send(T + 100, 'graph docker_cpu\ncategory docker\ninterval 10\ncontainer2.value 25\n');
  tick(T + 110);
  // container1 is now unknown, but container2 is still ok
  // The graph status is ok (not unknown), so the host should also be ok
  assert.equal(await hostStatus(), 'ok');

  // Both containers stop
  tick(T + 200);
  await send(T + 200, 'graph load\ncategory system\nload1.value 1\n');
  tick(T + 210);
  // Now both series are unknown → graph status is unknown, host status should be unknown
  assert.equal(await hostStatus(), 'unknown');
});
