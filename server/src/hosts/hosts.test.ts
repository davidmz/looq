import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Client, ifMatch, loginAs, testApp } from '../../test/helpers.ts';
import { normalizeIp } from './hosts.ts';

type App = Awaited<ReturnType<typeof testApp>>;

const sendMetrics = (
  app: App,
  token: string,
  body = 'graph g\nv.value 1',
  remoteAddress?: string,
) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/metrics',
    ...(remoteAddress ? { remoteAddress } : {}),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
    payload: body,
  });

async function addHost(admin: Client, name = 'db1', groupId?: string) {
  const res = await admin.post('/hosts', { name, ...(groupId && { groupId }) });
  assert.equal(res.statusCode, 201, res.body);
  return res.json() as { host: { id: string; version: number }; token: string };
}

test('an admin adds a host and its agent can send at once', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const { host, token } = await addHost(admin, ' db1 ');
  assert.match(host.id, /^[0-9a-z]{10}$/);
  assert.equal((host as unknown as { name: string }).name, 'db1');
  assert.equal((await sendMetrics(app, token)).statusCode, 200);

  const got = await admin.get(`/hosts/${host.id}`);
  assert.equal(got.statusCode, 200);
  assert.equal(got.headers.etag, '"1"');
  assert.equal(got.json().tokenActive, true);
  assert.notEqual(got.json().lastSeen, null);
  assert.equal(got.json().ingestWarnings, null);
  assert.equal((await admin.post('/hosts', { name: '  ' })).statusCode, 400);
});

test('reissuing a token stops the old one; revoking stops all', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const { host, token } = await addHost(admin);
  assert.equal((await sendMetrics(app, token)).statusCode, 200); // cached now
  const reissued = await admin.post(`/hosts/${host.id}/token`);
  const fresh = reissued.json().token as string;
  assert.notEqual(fresh, token);
  assert.equal((await sendMetrics(app, token)).statusCode, 401);
  assert.equal((await sendMetrics(app, fresh)).statusCode, 200);

  assert.equal((await admin.delete(`/hosts/${host.id}/token`)).statusCode, 204);
  assert.equal((await sendMetrics(app, fresh)).statusCode, 401);
  assert.equal((await admin.get(`/hosts/${host.id}`)).json().tokenActive, false);
});

test('rename, regroup and archive with If-Match; archived hosts still send', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const { host, token } = await addHost(admin);
  const group = (await admin.post('/groups', { name: 'prod' })).json();

  const v = ifMatch(await admin.get(`/hosts/${host.id}`));
  const res = await admin.patch(`/hosts/${host.id}`, { name: 'db-1', groupId: group.id }, v);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().group, { id: group.id, name: 'prod' });
  assert.equal((await admin.patch(`/hosts/${host.id}`, { name: 'x' }, v)).statusCode, 412);
  assert.equal((await admin.patch(`/hosts/${host.id}`, { name: 'x' })).statusCode, 428);
  const bad = await admin.patch(`/hosts/${host.id}`, { groupId: 'nope' }, ifMatch(res));
  assert.equal(bad.json().error.code, 'unknown_group');

  const archived = await admin.patch(
    `/hosts/${host.id}`,
    { archived: true, groupId: null },
    ifMatch(res),
  );
  assert.equal(archived.statusCode, 200, archived.body);
  assert.notEqual(archived.json().archivedAt, null);
  assert.equal(archived.json().group, null);
  assert.equal((await admin.get('/hosts')).json().total, 0);
  assert.equal((await admin.get('/hosts?archived=true')).json().total, 1);
  assert.equal((await sendMetrics(app, token)).statusCode, 200);

  const back = await admin.patch(`/hosts/${host.id}`, { archived: false }, ifMatch(archived));
  assert.equal(back.json().archivedAt, null);
  assert.equal(back.json().mayBeOff, false);
  const off = await admin.patch(`/hosts/${host.id}`, { mayBeOff: true }, ifMatch(back));
  assert.equal(off.json().mayBeOff, true);
  // a patch without the field keeps it
  const kept = await admin.patch(`/hosts/${host.id}`, { name: 'db-2' }, ifMatch(off));
  assert.equal(kept.json().mayBeOff, true);
  assert.equal((await admin.get('/hosts')).json().total, 1);
});

test('delete needs the name, goes to the trash and stops the token; restore brings it back', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const { host, token } = await addHost(admin);
  await sendMetrics(app, token);
  const wrong = await admin.delete(`/hosts/${host.id}`, { confirmName: 'db2' });
  assert.equal(wrong.json().error.code, 'confirm_mismatch');
  assert.equal((await admin.delete(`/hosts/${host.id}`, { confirmName: 'db1' })).statusCode, 204);

  assert.equal((await sendMetrics(app, token)).statusCode, 401);
  assert.equal((await admin.get(`/hosts/${host.id}`)).statusCode, 404);
  assert.equal((await admin.get('/hosts')).json().total, 0);
  assert.equal((await admin.get('/hosts?deleted=true')).json().total, 1);

  const restored = await admin.post(`/hosts/${host.id}/restore`);
  assert.equal(restored.statusCode, 200);
  assert.equal(restored.json().deletedAt, null);
  assert.equal((await sendMetrics(app, token)).statusCode, 200);
  assert.equal((await admin.post(`/hosts/${host.id}/restore`)).statusCode, 409);
});

test('a user sees only granted hosts; categories narrow the grant', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const a = await addHost(admin, 'a');
  const b = await addHost(admin, 'b');
  assert.equal((await user.get('/hosts')).json().total, 0);
  assert.equal((await user.get(`/hosts/${a.host.id}`)).statusCode, 404);

  const grant = await admin.put(`/hosts/${a.host.id}/access/${user.id}`, {
    categories: ['system', 'disk', 'system'],
  });
  assert.equal(grant.statusCode, 200);
  assert.deepEqual(grant.json().items, [
    {
      user: { id: user.id, name: user.email, email: user.email },
      categories: ['disk', 'system'],
      via: 'host',
    },
  ]);
  assert.deepEqual(
    (await user.get('/hosts')).json().items.map((h: { name: string }) => h.name),
    ['a'],
  );
  assert.equal((await user.get(`/hosts/${a.host.id}`)).statusCode, 200);
  assert.equal((await user.get(`/hosts/${b.host.id}`)).statusCode, 404);
  // a user with access still cannot manage the host
  assert.equal((await user.post(`/hosts/${a.host.id}/token`)).statusCode, 403);
  assert.equal((await user.get(`/hosts/${a.host.id}/access`)).statusCode, 403);
  assert.equal((await user.get('/hosts?deleted=true')).statusCode, 403);
  assert.equal((await user.post('/hosts', { name: 'c' })).statusCode, 403);

  const all = await admin.put(`/hosts/${a.host.id}/access/${user.id}`, {
    categories: ['disk', '*'],
  });
  assert.deepEqual(all.json().items[0].categories, ['*']);
  const bad = await admin.put(`/hosts/${a.host.id}/access/${user.id}`, { categories: ['Disk!'] });
  assert.equal(bad.statusCode, 400);
  assert.equal(
    (await admin.put(`/hosts/${a.host.id}/access/999`, { categories: ['*'] })).statusCode,
    404,
  );

  assert.equal((await admin.delete(`/hosts/${a.host.id}/access/${user.id}`)).statusCode, 204);
  assert.equal((await user.get(`/hosts/${a.host.id}`)).statusCode, 404);
});

test('a group grant covers every host of the group, including later ones', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const group = (await admin.post('/groups', { name: 'prod' })).json();
  const a = await addHost(admin, 'a', group.id);
  await addHost(admin, 'outside');
  assert.equal((await admin.put(`/groups/${group.id}/access/${user.id}`)).statusCode, 200);
  const later = await addHost(admin, 'later', group.id);

  const names = (await user.get('/hosts')).json().items.map((h: { name: string }) => h.name);
  assert.deepEqual(names, ['a', 'later']);
  assert.equal((await user.get(`/hosts/${later.host.id}`)).statusCode, 200);
  // the grant shows on the host, marked as coming from the group
  const access = (await admin.get(`/hosts/${a.host.id}/access`)).json().items;
  assert.deepEqual(access, [
    { user: { id: user.id, name: user.email, email: user.email }, categories: ['*'], via: 'group' },
  ]);
  // revoking on the host does not touch the group grant
  await admin.delete(`/hosts/${a.host.id}/access/${user.id}`);
  assert.equal((await user.get(`/hosts/${a.host.id}`)).statusCode, 200);
  await admin.delete(`/groups/${group.id}/access/${user.id}`);
  assert.equal((await user.get(`/hosts/${a.host.id}`)).statusCode, 404);
});

test('hosts carry no subscription flag: notifications are for everyone who sees them', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const a = await addHost(admin, 'alpha');
  const items = (await admin.get('/hosts')).json().items as object[];
  assert.equal(items.length, 1);
  assert.equal('subscribed' in (items[0] as object), false);
  assert.equal((await admin.get(`/hosts/${a.host.id}`)).json().subscribed, undefined);
});

test('host IP is detected from metrics and can be overridden manually', async (t) => {
  assert.equal(normalizeIp(' 203.0.113.1 '), '203.0.113.1');
  assert.equal(normalizeIp('::ffff:203.0.113.1'), '203.0.113.1');
  assert.equal(normalizeIp('2001:db8::1'), '2001:db8::1');
  assert.equal(normalizeIp('not-an-ip'), null);
  assert.equal(normalizeIp(''), null);
  assert.equal(normalizeIp(null), null);

  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const { host, token } = await addHost(admin, 'vps1');

  const initial = (await admin.get(`/hosts/${host.id}`)).json();
  assert.equal(initial.ip, null);
  assert.equal(initial.detectedIp, null);
  assert.equal(initial.ipOverride, null);

  assert.equal(
    (await sendMetrics(app, token, 'graph g\nv.value 1', '::ffff:203.0.113.5')).statusCode,
    200,
  );
  const detectedRes = await admin.get(`/hosts/${host.id}`);
  const detected = detectedRes.json();
  assert.equal(detected.ip, '203.0.113.5');
  assert.equal(detected.detectedIp, '203.0.113.5');
  assert.equal(detected.ipOverride, null);

  const bad = await admin.patch(
    `/hosts/${host.id}`,
    { ipOverride: 'not-an-ip' },
    ifMatch(detectedRes),
  );
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error.code, 'invalid_ip');

  const overriddenRes = await admin.patch(
    `/hosts/${host.id}`,
    { ipOverride: ' ::ffff:198.51.100.7 ' },
    ifMatch(detectedRes),
  );
  assert.equal(overriddenRes.statusCode, 200);
  assert.equal(overriddenRes.json().ip, '198.51.100.7');
  assert.equal(overriddenRes.json().detectedIp, '203.0.113.5');
  assert.equal(overriddenRes.json().ipOverride, '198.51.100.7');

  // patching another field keeps ipOverride
  const keptRes = await admin.patch(
    `/hosts/${host.id}`,
    { name: 'vps1-renamed' },
    ifMatch(overriddenRes),
  );
  assert.equal(keptRes.statusCode, 200);
  assert.equal(keptRes.json().ipOverride, '198.51.100.7');

  // IPv6 override works
  const v6Res = await admin.patch(
    `/hosts/${host.id}`,
    { ipOverride: '2001:db8::9' },
    ifMatch(keptRes),
  );
  assert.equal(v6Res.statusCode, 200);
  assert.equal(v6Res.json().ip, '2001:db8::9');
  assert.equal(v6Res.json().ipOverride, '2001:db8::9');

  // blank string clears override and falls back to detectedIp
  const clearedByBlank = await admin.patch(
    `/hosts/${host.id}`,
    { ipOverride: '   ' },
    ifMatch(v6Res),
  );
  assert.equal(clearedByBlank.statusCode, 200);
  assert.equal(clearedByBlank.json().ip, '203.0.113.5');
  assert.equal(clearedByBlank.json().ipOverride, null);

  // null clears override as well
  const setAgain = await admin.patch(
    `/hosts/${host.id}`,
    { ipOverride: '198.51.100.8' },
    ifMatch(clearedByBlank),
  );
  const clearedByNull = await admin.patch(
    `/hosts/${host.id}`,
    { ipOverride: null },
    ifMatch(setAgain),
  );
  assert.equal(clearedByNull.statusCode, 200);
  assert.equal(clearedByNull.json().ip, '203.0.113.5');
  assert.equal(clearedByNull.json().ipOverride, null);
});

test('admin reorders hosts within a group; non-admins and mixed groups are rejected', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const viewer = await loginAs(app, 'user');
  const groupA = (await admin.post('/groups', { name: 'Alpha' })).json().id as string;
  const groupB = (await admin.post('/groups', { name: 'Beta' })).json().id as string;

  const h1 = (await addHost(admin, 'a-host', groupA)).host.id;
  const h2 = (await addHost(admin, 'b-host', groupA)).host.id;
  const h3 = (await addHost(admin, 'c-host', groupA)).host.id;
  const other = (await addHost(admin, 'other-host', groupB)).host.id;

  // Non-admin cannot reorder
  assert.equal((await viewer.put('/hosts/order', { ids: [h3, h1, h2] })).statusCode, 403);
  // Duplicates, unknown IDs, and mixed groups are rejected
  assert.equal((await admin.put('/hosts/order', { ids: [h1, h1] })).statusCode, 400);
  assert.equal((await admin.put('/hosts/order', { ids: [h1, 'missing123'] })).statusCode, 400);
  assert.equal((await admin.put('/hosts/order', { ids: [h1, other] })).statusCode, 400);

  // Valid reorder within one group succeeds and persists in GET /hosts
  assert.equal((await admin.put('/hosts/order', { ids: [h3, h1, h2] })).statusCode, 204);
  const list = (await admin.get('/hosts')).json().items as Array<{
    id: string;
    group: { id: string } | null;
    position: number;
  }>;
  const inA = list.filter((h) => h.group?.id === groupA);
  assert.deepEqual(
    inA.map((h) => [h.id, h.position]),
    [
      [h3, 0],
      [h1, 1],
      [h2, 2],
    ],
  );
});
