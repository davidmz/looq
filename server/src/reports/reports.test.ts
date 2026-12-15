import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeClock, loginAs, testApp } from '../../test/helpers.ts';

test('host reports keep the last successful snapshot per plugin and follow category access', async (t) => {
  const clock = fakeClock();
  const ts = Math.floor(clock.now() / 1000);
  const app = await testApp(t, {}, { clock });
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const { host, token } = (await admin.post('/hosts', { name: 'db1' })).json();
  const h = `/hosts/${host.id}`;
  const grant = (categories: string[]) => admin.put(`${h}/access/${user.id}`, { categories });
  const send = async (at: number, body: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/metrics',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
      payload: `@ts ${at}\n${body}`,
    });
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };
  const report = (plugin: string, rows = '', category = 'packages') =>
    `@plugin ${plugin}\nreport inventory\ncategory ${category}\ninterval 50\ncols Package\tSTATUS\n${rows}`;
  const packages = async () =>
    (await admin.get(h)).json().categories.find((c: { key: string }) => c.key === 'packages');

  await send(
    ts,
    report('updates', 'row nginx\tCRIT\n') +
      report('versions') +
      '@plugin cpu\ngraph cpu\ncategory system\nv.value 1\n',
  );
  const initial = await packages();
  assert.equal(initial.status, 'critical');
  assert.deepEqual(initial.graphs, []);
  assert.deepEqual(
    initial.reports.map((r: { plugin: string }) => r.plugin),
    ['updates', 'versions'],
  );
  assert.deepEqual(initial.reports[0], {
    key: 'inventory',
    plugin: 'updates',
    title: 'inventory',
    category: 'packages',
    status: 'CRIT',
    checkedAt: ts,
    stale: false,
    columns: ['Package', 'STATUS'],
    rows: [{ cells: ['nginx', 'CRIT'], status: 'CRIT' }],
  });

  await grant(['system']);
  assert.equal((await user.get(h)).json().status, 'ok');
  assert.equal((await user.get('/hosts')).json().items[0].status, 'ok');
  assert.deepEqual(
    (await user.get(h)).json().categories.map((c: { key: string }) => c.key),
    ['system'],
  );
  await grant(['packages']);
  assert.equal((await user.get('/hosts')).json().items[0].status, 'critical');

  clock.advance(151_000);
  await send(ts, report('updates', '', 'other'));
  assert.deepEqual(await send(ts - 48 * 3600, report('updates')), { accepted: 0, warnings: [] });
  await send(ts + 151, '@plugin updates\nreport inventory\nrow nginx\tOK');
  const stale = await packages();
  assert.equal(stale.reports[0].stale, true);
  assert.equal(stale.reports[0].checkedAt, ts);
  assert.deepEqual(stale.reports[0].rows, initial.reports[0].rows);
  assert.equal(stale.status, 'critical');

  await send(ts + 151, report('updates'));
  const empty = await packages();
  assert.equal(empty.status, 'ok');
  assert.equal(empty.reports[0].checkedAt, ts + 151);
  assert.equal(empty.reports[0].stale, false);
  assert.deepEqual(empty.reports[0].rows, []);
  assert.equal(empty.reports[1].checkedAt, ts);
  assert.equal((await user.get(h)).json().status, 'ok');
});
