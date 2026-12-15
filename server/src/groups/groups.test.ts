import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ifMatch, loginAs, testApp } from '../../test/helpers.ts';

test('groups: create in order, rename and move with If-Match', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const prod = (await admin.post('/groups', { name: ' prod ' })).json();
  const office = (await admin.post('/groups', { name: 'office' })).json();
  assert.deepEqual([prod.name, prod.position, office.position], ['prod', 0, 1]);
  assert.equal((await admin.post('/groups', { name: ' ' })).statusCode, 400);

  const moved = await admin.patch(
    `/groups/${office.id}`,
    { position: 0 },
    ifMatch({ json: () => office }),
  );
  assert.equal(moved.statusCode, 200);
  await admin.patch(
    `/groups/${prod.id}`,
    { name: 'production', position: 1 },
    { 'if-match': '"1"' },
  );
  const list = (await admin.get('/groups')).json();
  assert.deepEqual(
    list.items.map((g: { name: string }) => g.name),
    ['office', 'production'],
  );
  const stale = await admin.patch(`/groups/${office.id}`, { name: 'x' }, { 'if-match': '"1"' });
  assert.equal(stale.statusCode, 412);
  assert.equal(stale.json().current.name, 'office');
});

test('deleting a group keeps its hosts, without a group', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const group = (await admin.post('/groups', { name: 'prod' })).json();
  const host = (await admin.post('/hosts', { name: 'db1', groupId: group.id })).json().host;
  await admin.put(`/groups/${group.id}/access/${user.id}`);
  assert.equal((await admin.get('/groups')).json().items[0].hostCount, 1);

  assert.equal((await admin.delete(`/groups/${group.id}`)).statusCode, 204);
  const got = await admin.get(`/hosts/${host.id}`);
  assert.equal(got.json().group, null);
  // the grant went with the group
  assert.equal((await user.get(`/hosts/${host.id}`)).statusCode, 404);
  assert.equal((await admin.get(`/groups/${group.id}/access`)).statusCode, 404);
});

test('users see groups they have a grant on or a host in; only admins manage them', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const granted = (await admin.post('/groups', { name: 'granted' })).json();
  const viaHost = (await admin.post('/groups', { name: 'via host' })).json();
  const hidden = (await admin.post('/groups', { name: 'hidden' })).json();
  const host = (await admin.post('/hosts', { name: 'db1', groupId: viaHost.id })).json().host;
  await admin.post('/hosts', { name: 'db2', groupId: viaHost.id });
  await admin.put(`/groups/${granted.id}/access/${user.id}`);
  await admin.put(`/hosts/${host.id}/access/${user.id}`, { categories: ['disk'] });

  const mine = (await user.get('/groups')).json().items;
  assert.deepEqual(
    mine.map((g: { name: string; hostCount: number }) => [g.name, g.hostCount]),
    [
      ['granted', 0],
      ['via host', 1],
    ],
  );
  assert.equal(
    (await user.patch(`/groups/${hidden.id}`, { name: 'x' }, { 'if-match': '"1"' })).statusCode,
    404,
  );
  assert.equal(
    (await user.patch(`/groups/${granted.id}`, { name: 'x' }, { 'if-match': '"1"' })).statusCode,
    403,
  );
  assert.equal((await user.post('/groups', { name: 'x' })).statusCode, 403);

  const access = await admin.get(`/groups/${granted.id}/access`);
  assert.deepEqual(access.json().items, [
    { user: { id: user.id, name: user.email, email: user.email } },
  ]);
});
