import assert from 'node:assert/strict';
import { test } from 'node:test';
import { client, fakeClock, loginAs, REQUIRED_ENV, tempDir, testApp } from '../../test/helpers.ts';
import { run } from '../cli.ts';
import { ensureFirstAdminInvite } from './invites.ts';

const tokenOf = (link: string) => link.split('#')[1] as string;

test('the first administrator comes from the link the server logs while there are no users', async (t) => {
  const app = await testApp(t);
  const first = ensureFirstAdminInvite(app.ctx) as string;
  const link = ensureFirstAdminInvite(app.ctx) as string;
  assert.match(link, /^http:\/\/localhost:5173\/invite#[\w-]{43}$/);
  // every start issues a new link, the earlier one stops working
  const old = await client(app).post('/auth/invite/check', { token: tokenOf(first) });
  assert.equal(old.statusCode, 404);
  const check = await client(app).post('/auth/invite/check', { token: tokenOf(link) });
  assert.equal(check.json().email, null);

  const noEmail = await client(app).post('/auth/invite/accept', {
    token: tokenOf(link),
    name: 'Admin',
    password: 'long enough',
  });
  assert.equal(noEmail.statusCode, 400);
  const res = await client(app).post('/auth/invite/accept', {
    token: tokenOf(link),
    name: ' Admin ',
    password: 'long enough',
    email: 'Admin@Example.com',
    locale: 'en',
  });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(
    { ...(res.json() as object), createdAt: 0 },
    {
      id: 1,
      email: 'admin@example.com',
      name: 'Admin',
      role: 'admin',
      locale: 'en',
      notifyLevel: 'warning',
      notifyEmail: true,
      disabledAt: null,
      createdAt: 0,
      version: 1,
    },
  );
  // signed in right away
  assert.equal((await client(app, res.headers['set-cookie'] as string).get('/me')).statusCode, 200);
  assert.equal(ensureFirstAdminInvite(app.ctx), null);
  const reuse = await client(app).post('/auth/invite/check', { token: tokenOf(link) });
  assert.equal(reuse.statusCode, 404);
});

test('an admin invites a user; the invite is listed, replaced and revoked', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const res = await admin.post('/invites', { email: 'Bob@example.com' });
  assert.equal(res.statusCode, 201);
  assert.equal(res.json().email, 'bob@example.com');
  assert.equal(res.json().role, 'user');
  const again = await admin.post('/invites', { email: 'bob@example.com', role: 'admin' });
  // only the latest link works
  const old = await client(app).post('/auth/invite/check', { token: tokenOf(res.json().link) });
  assert.equal(old.statusCode, 404);
  const list = await admin.get('/invites');
  assert.deepEqual(
    list.json().items.map((i: { email: string; role: string }) => [i.email, i.role]),
    [['bob@example.com', 'admin']],
  );
  assert.equal((await admin.delete(`/invites/${again.json().id}`)).statusCode, 204);
  assert.equal((await admin.delete(`/invites/${again.json().id}`)).statusCode, 404);
  const gone = await client(app).post('/auth/invite/check', { token: tokenOf(again.json().link) });
  assert.equal(gone.statusCode, 404);
});

test('accepting checks the password length and the address', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin', 'admin@example.com');
  assert.equal((await admin.post('/invites', { email: 'admin@example.com' })).statusCode, 409);
  const { link } = (await admin.post('/invites', { email: 'c@example.com' })).json();
  const short = await client(app).post('/auth/invite/accept', {
    token: tokenOf(link),
    name: 'C',
    password: 'short',
  });
  assert.equal(short.statusCode, 400);
  assert.match(short.json().error.message, /at least 8/);
  const ok = await client(app).post('/auth/invite/accept', {
    token: tokenOf(link),
    name: 'C',
    password: 'long enough',
    email: 'other@example.com',
  });
  // the invite's address wins over one in the body
  assert.equal(ok.json().email, 'c@example.com');
  assert.equal(ok.json().locale, 'ru');
});

test('invites expire', async (t) => {
  const clock = fakeClock();
  const app = await testApp(t, { LOOQ_INVITE_DAYS: '1' }, { clock });
  const admin = await loginAs(app, 'admin');
  const { link } = (await admin.post('/invites', { email: 'd@example.com' })).json();
  clock.advance(86_401_000);
  const res = await client(app).post('/auth/invite/check', { token: tokenOf(link) });
  assert.equal(res.statusCode, 404);
  assert.equal((await admin.get('/invites')).json().total, 0);
});

test('users cannot manage invites', async (t) => {
  const app = await testApp(t);
  const user = await loginAs(app);
  assert.equal((await user.post('/invites', { email: 'e@example.com' })).statusCode, 403);
  assert.equal((await user.get('/invites')).statusCode, 403);
  assert.equal((await user.delete('/invites/1')).statusCode, 403);
  const admin = await loginAs(app, 'admin');
  assert.equal((await admin.post('/invites', { email: 'not an email' })).statusCode, 400);
});

test('looq create-admin prints a working admin invite', async (t) => {
  const dir = tempDir();
  const lines: string[] = [];
  const code = await run(
    ['create-admin', 'Root@example.com'],
    { ...REQUIRED_ENV, LOOQ_DATA_DIR: dir },
    (l) => lines.push(l),
  );
  assert.equal(code, 0);
  const link = /(http\S+)$/.exec(lines[0] as string)?.[1] as string;
  const app = await testApp(t, { LOOQ_DATA_DIR: dir });
  const res = await client(app).post('/auth/invite/accept', {
    token: tokenOf(link),
    name: 'Root',
    password: 'long enough',
  });
  assert.equal(res.json().role, 'admin');
  assert.equal(res.json().email, 'root@example.com');
});
