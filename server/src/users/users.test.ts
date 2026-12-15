import assert from 'node:assert/strict';
import { test } from 'node:test';
import { client, ifMatch, loginAs, PASSWORD, sessionCookie, testApp } from '../../test/helpers.ts';

test('me: name and language change with If-Match', async (t) => {
  const app = await testApp(t);
  const me = await loginAs(app);
  const got = await me.get('/me');
  assert.equal(got.headers.etag, '"1"');
  assert.equal((await me.patch('/me', { name: 'Ann' })).statusCode, 428);
  const res = await me.patch('/me', { name: ' Ann ', locale: 'en' }, ifMatch(got));
  assert.equal(res.statusCode, 200);
  assert.deepEqual([res.json().name, res.json().locale, res.json().version], ['Ann', 'en', 2]);
  assert.equal(res.headers.etag, '"2"');

  const stale = await me.patch('/me', { name: 'Old' }, ifMatch(got));
  assert.equal(stale.statusCode, 412);
  assert.equal(stale.json().current.name, 'Ann');
  assert.equal((await me.patch('/me', { name: ' ' }, ifMatch(res))).statusCode, 400);
  assert.equal((await me.patch('/me', { role: 'admin' }, ifMatch(res))).statusCode, 400);
});

test('me: a password change needs the current one and ends other sessions', async (t) => {
  const app = await testApp(t);
  const me = await loginAs(app);
  const other = await client(app).post('/auth/login', { email: me.email, password: PASSWORD });
  const elsewhere = client(app, sessionCookie(other));

  const v = ifMatch(await me.get('/me'));
  const wrong = await me.patch('/me', { password: 'new password', currentPassword: 'nope' }, v);
  assert.equal(wrong.statusCode, 403);
  const res = await me.patch('/me', { password: 'new password', currentPassword: PASSWORD }, v);
  assert.equal(res.statusCode, 200);
  assert.equal((await me.get('/me')).statusCode, 200);
  assert.equal((await elsewhere.get('/me')).statusCode, 401);
  const login = await client(app).post('/auth/login', {
    email: me.email,
    password: 'new password',
  });
  assert.equal(login.statusCode, 200);
});

test('admins list users and change roles; users cannot', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const list = await admin.get('/users');
  assert.equal(list.json().total, 2);
  assert.equal((await user.get('/users')).statusCode, 403);
  assert.equal(
    (await user.patch(`/users/${admin.id}`, { role: 'user' }, { 'if-match': '"1"' })).statusCode,
    403,
  );

  const res = await admin.patch(`/users/${user.id}`, { role: 'admin' }, { 'if-match': '"1"' });
  assert.equal(res.json().role, 'admin');
  assert.equal((await user.get('/users')).statusCode, 200);
  assert.equal(
    (await admin.patch(`/users/${user.id}`, { role: 'boss' }, ifMatch(res))).statusCode,
    400,
  );
  assert.equal(
    (await admin.patch('/users/999', { role: 'user' }, { 'if-match': '"1"' })).statusCode,
    404,
  );
});

test('the last administrator cannot be demoted or disabled', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const demote = await admin.patch(`/users/${admin.id}`, { role: 'user' }, { 'if-match': '"1"' });
  assert.equal(demote.statusCode, 409);
  assert.equal(demote.json().error.code, 'last_admin');
  const disable = await admin.patch(
    `/users/${admin.id}`,
    { disabled: true },
    { 'if-match': '"1"' },
  );
  assert.equal(disable.statusCode, 409);

  const second = await loginAs(app, 'admin');
  const ok = await admin.patch(`/users/${admin.id}`, { role: 'user' }, { 'if-match': '"1"' });
  assert.equal(ok.statusCode, 200);
  // a disabled admin does not count either
  const off = await second.patch(`/users/${second.id}`, { disabled: true }, { 'if-match': '"1"' });
  assert.equal(off.statusCode, 409);
});

test('a disabled user comes back on enable', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const off = await admin.patch(`/users/${user.id}`, { disabled: true }, { 'if-match': '"1"' });
  assert.notEqual(off.json().disabledAt, null);
  const on = await admin.patch(`/users/${user.id}`, { disabled: false }, ifMatch(off));
  assert.equal(on.json().disabledAt, null);
  const login = await client(app).post('/auth/login', { email: user.email, password: PASSWORD });
  assert.equal(login.statusCode, 200);
});
