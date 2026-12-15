import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { fakeClock, ifMatch, loginAs, testApp } from '../../test/helpers.ts';
import { withGaps } from './data.ts';

const T0 = 1793630000;

const SYSTEM = (ts: number, cpu: number) => `@ts ${ts}
@plugin load
graph load
title Load
category system
load1.value 0.5
load1.warning >4
@plugin cpu
graph cpu
category system
user.type COUNTER
user.value ${cpu}
`;
const DISK = (ts: number) => `@ts ${ts}
@plugin df
graph df
category disk
interval 60
root.label /
root.value 42
`;

async function setup(t: TestContext) {
  const clock = fakeClock(T0 * 1000);
  const app = await testApp(t, {}, { clock });
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const { host, token } = (await admin.post('/hosts', { name: 'db1' })).json();
  const send = async (body: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      payload: body,
    });
    assert.equal(res.statusCode, 200, res.body);
  };
  await send(SYSTEM(T0, 100) + DISK(T0));
  await send(SYSTEM(T0 + 10, 150));
  return { app, clock, admin, user, host, send, h: `/hosts/${host.id}` };
}

test('the host page lists categories in the user scope with last values', async (t) => {
  const { admin, user, h } = await setup(t);
  const page = (await admin.get(h)).json();
  assert.deepEqual(
    page.categories.map((c: { key: string; graphs: { key: string }[] }) => [
      c.key,
      c.graphs.map((g) => g.key),
    ]),
    [
      ['disk', ['df']],
      ['system', ['cpu', 'load']],
    ],
  );
  const load = page.categories[1].graphs[1];
  assert.deepEqual(load.fields[0], {
    key: 'load1',
    label: 'load1',
    type: 'GAUGE',
    warning: ['>4'],
    critical: [],
    warningSource: 'plugin',
    criticalSource: 'plugin',
    pluginWarning: ['>4'],
    pluginCritical: [],
    max: null,
    last: { ts: T0 + 10, value: 0.5 },
    state: 'ok',
    stateSince: T0,
    version: 1,
  });
  // a counter's last value is its rate
  assert.deepEqual(page.categories[1].graphs[0].fields[0].last, { ts: T0 + 10, value: 5 });

  await admin.put(`${h}/access/${user.id}`, { categories: ['disk'] });
  const mine = (await user.get(h)).json();
  assert.deepEqual(
    mine.categories.map((c: { key: string }) => c.key),
    ['disk'],
  );
  assert.equal((await user.get(`${h}/graphs/load`)).statusCode, 404);
  assert.equal((await user.get(`${h}/graphs/df`)).json().fields[0].label, '/');
  assert.equal((await user.get(`${h}/graphs/nope`)).statusCode, 404);
});

test('hidden graphs are gone for users and marked for admins', async (t) => {
  const { admin, user, h } = await setup(t);
  await admin.put(`${h}/access/${user.id}`, { categories: ['*'] });
  const hidden = await admin.patch(`${h}/graphs/load`, { hidden: true });
  assert.equal(hidden.json().hidden, true);
  assert.equal((await user.patch(`${h}/graphs/load`, { hidden: false })).statusCode, 404);
  assert.equal((await user.patch(`${h}/graphs/cpu`, { hidden: true })).statusCode, 403);

  const keys = (res: { json(): { categories: { graphs: { key: string }[] }[] } }) =>
    res.json().categories.flatMap((c) => c.graphs.map((g) => g.key));
  assert.deepEqual(keys(await user.get(h)), ['df', 'cpu']);
  assert.deepEqual(keys(await admin.get(h)), ['df', 'cpu', 'load']);
  assert.equal((await user.get(`${h}/graphs/load`)).statusCode, 404);
  const data = (await admin.get(`${h}/data?category=system`)).json();
  assert.deepEqual(
    data.graphs.map((g: { key: string }) => g.key),
    ['cpu'],
  );

  await admin.patch(`${h}/graphs/load`, { hidden: false });
  assert.deepEqual(keys(await user.get(h)), ['df', 'cpu', 'load']);
});

test('a forgotten graph returns with newer samples; a silent one goes stale', async (t) => {
  const { admin, clock, send, h } = await setup(t);
  const keys = async () =>
    (await admin.get(h))
      .json()
      .categories.flatMap((c: { graphs: { key: string }[] }) => c.graphs.map((g) => g.key));
  assert.equal((await admin.post(`${h}/graphs/df/forget`)).statusCode, 204);
  assert.deepEqual(await keys(), ['cpu', 'load']);
  // still reachable by a direct link
  assert.equal((await admin.get(`${h}/graphs/df`)).statusCode, 200);
  await send(DISK(T0 + 60));
  assert.deepEqual(await keys(), ['df', 'cpu', 'load']);

  clock.set((T0 + 7 * 86_400 + 120) * 1000);
  await send(SYSTEM(T0 + 7 * 86_400 + 120, 200));
  // df last sent at T0 + 60: more than LOOQ_STALE_DAYS ago
  assert.deepEqual(await keys(), ['cpu', 'load']);
});

test('threshold overrides replace a level, null returns to the plugin', async (t) => {
  const { admin, user, send, h } = await setup(t);
  const url = `${h}/graphs/load/fields/load1`;
  assert.equal((await admin.patch(url, { critical: ['>8'] })).statusCode, 428);
  const res = await admin.patch(
    url,
    { critical: ['> 8', '<0'], warning: [] },
    { 'if-match': '"1"' },
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    [res.json().warning, res.json().warningSource, res.json().critical, res.json().criticalSource],
    [[], 'override', ['>8', '<0'], 'override'],
  );
  assert.deepEqual(res.json().pluginWarning, ['>4']);
  assert.equal(res.headers.etag, '"2"');

  // the agent sending its description again leaves the override and its version alone
  await send(SYSTEM(T0 + 20, 200));
  const got = (await admin.get(`${h}/graphs/load`)).json().fields[0];
  assert.deepEqual([got.critical, got.version], [['>8', '<0'], 2]);

  const back = await admin.patch(url, { warning: null }, ifMatch(res));
  assert.deepEqual([back.json().warning, back.json().warningSource], [['>4'], 'plugin']);
  assert.deepEqual(back.json().critical, ['>8', '<0']);

  const stale = await admin.patch(url, { warning: null }, ifMatch(res));
  assert.equal(stale.statusCode, 412);
  assert.equal(stale.json().current.version, 3);
  const bad = await admin.patch(url, { warning: ['80', '>1'] }, ifMatch(back));
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error.message, /: 80$/);
  assert.equal(
    (await admin.patch(`${h}/graphs/load/fields/nope`, {}, ifMatch(back))).statusCode,
    404,
  );
  await admin.put(`${h}/access/${user.id}`, { categories: ['*'] });
  assert.equal((await user.patch(url, { warning: null }, ifMatch(back))).statusCode, 403);
});

test('data: raw points per field, a whole category or one graph', async (t) => {
  const { admin, user, send, clock, h } = await setup(t);
  await send(SYSTEM(T0 + 60, 450)); // 50 s after the previous one: a gap
  clock.set((T0 + 70) * 1000);

  const one = await admin.get(`${h}/data?graph=load&from=${T0}&to=${T0 + 70}`);
  assert.deepEqual(one.json(), {
    graphs: [
      {
        key: 'load',
        step: 10,
        series: [
          {
            field: 'load1',
            points: [
              [T0, 0.5, 0.5, 0.5],
              [T0 + 10, 0.5, 0.5, 0.5],
              [T0 + 20, null, null, null],
              [T0 + 60, 0.5, 0.5, 0.5],
            ],
          },
        ],
        alerts: [],
      },
    ],
  });
  // defaults: the last three hours; the counter after the gap has no point
  const cat = (await admin.get(`${h}/data?category=system`)).json();
  assert.deepEqual(
    cat.graphs.map((g: { key: string; series: { points: unknown[] }[] }) => [
      g.key,
      g.series[0]?.points.length,
    ]),
    [
      ['cpu', 1],
      ['load', 4],
    ],
  );
  const narrow = await admin.get(`${h}/data?graph=load&from=${T0 + 5}&to=${T0 + 15}`);
  assert.equal(narrow.json().graphs[0].series[0].points.length, 1);

  assert.equal((await admin.get(`${h}/data`)).statusCode, 400);
  assert.equal((await admin.get(`${h}/data?graph=load&category=system`)).statusCode, 400);
  assert.equal((await admin.get(`${h}/data?graph=load&from=10&to=5`)).statusCode, 400);
  assert.deepEqual((await admin.get(`${h}/data?category=nothing`)).json(), { graphs: [] });

  await admin.put(`${h}/access/${user.id}`, { categories: ['disk'] });
  assert.equal((await user.get(`${h}/data?category=system`)).statusCode, 404);
  assert.equal((await user.get(`${h}/data?graph=load`)).statusCode, 404);
  assert.equal((await user.get(`${h}/data?graph=df`)).statusCode, 200);
});

test('withGaps breaks lines longer than two steps', () => {
  assert.deepEqual(
    withGaps(
      [
        [0, 1, 1, 1],
        [20, 2, 2, 2],
        [51, 3, 3, 3],
      ],
      10,
    ),
    [
      [0, 1, 1, 1],
      [20, 2, 2, 2],
      [30, null, null, null],
      [51, 3, 3, 3],
    ],
  );
  assert.deepEqual(withGaps([], 10), []);
});

test('overrides in % need a known max; units are kept as written', async (t) => {
  const { admin, send, h } = await setup(t);
  await send(
    [
      `@ts ${T0 + 30}`,
      'graph commit',
      'category system',
      'used.value 50',
      'used.max limit',
      'limit.value 100',
      'graph temp',
      'category system',
      't.value 1',
      'graph memory',
      'category system',
      'stack yes',
      'used.value 1',
      'available.value 3',
      '',
    ].join('\n'),
  );
  const field = async (g: string, f: string) =>
    (await admin.get(`${h}/graphs/${g}`)).json().fields.find((x: { key: string }) => x.key === f);
  const patch = async (g: string, f: string, body: object) =>
    admin.patch(`${h}/graphs/${g}/fields/${f}`, body, {
      'if-match': `"${(await field(g, f)).version}"`,
    });

  // the plugin's max is told to the client
  assert.equal((await field('commit', 'used')).max, 'limit');
  assert.equal((await field('temp', 't')).max, null);

  const none = await patch('temp', 't', { warning: ['>80%'] });
  assert.equal(none.statusCode, 400);
  assert.match(none.json().error.message, /No maximum is known.*>80%/);
  assert.equal(none.json().error.details[0].path, '/warning');
  assert.deepEqual((await field('temp', 't')).warning, [], 'nothing was stored');

  // absolute values with a prefix are fine without a max, and kept as written
  const units = await patch('temp', 't', { warning: ['> 85Gi'], critical: ['<500M'] });
  assert.equal(units.statusCode, 200);
  assert.deepEqual([units.json().warning, units.json().critical], [['>85Gi'], ['<500M']]);

  assert.equal((await patch('commit', 'used', { warning: ['>85%'] })).statusCode, 200);
  assert.equal((await patch('memory', 'used', { critical: ['>=90%'] })).statusCode, 200);
});

test('graph status is unknown only when all series are unknown', async (t) => {
  const { app, clock, admin, send, h } = await setup(t);
  await send(`@ts ${T0 + 30}
@plugin docker
graph docker_cpu
category docker
interval 10
container1.value 10
container2.value 20
graph load
category system
load1.value 1
`);
  const tick = (ts: number) => {
    clock.set(ts * 1000);
    app.ctx.states.tick();
  };
  const graphStatus = async (key: string) => {
    const page = (await admin.get(h)).json();
    return page.categories
      .flatMap((c: { graphs: { key: string; status: string }[] }) => c.graphs)
      .find((g: { key: string }) => g.key === key)?.status;
  };

  // Both containers active → status is ok
  assert.equal(await graphStatus('docker_cpu'), 'ok');

  // After max(3*10, 60) = 60s from T0+30, one container stops
  clock.set((T0 + 100) * 1000);
  await send(`@ts ${T0 + 100}
@plugin docker
graph docker_cpu
category docker
interval 10
container2.value 25
graph load
category system
load1.value 1.5
`);
  tick(T0 + 110);
  // container1 silent for >60s → unknown, but container2 is ok
  // graph status should NOT be unknown (at least one series is ok)
  const statusMixed = await graphStatus('docker_cpu');
  assert.notEqual(statusMixed, 'unknown', 'graph with one active series should not be unknown');

  // Both containers stop, but host keeps sending load data
  clock.set((T0 + 200) * 1000);
  await send(`@ts ${T0 + 200}
graph load
category system
load1.value 2
`);
  tick(T0 + 200);
  // Now both series are unknown → graph status should be unknown
  assert.equal(await graphStatus('docker_cpu'), 'unknown');
});
