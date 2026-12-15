import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  client,
  createUser,
  fakeClock,
  loginAs,
  PASSWORD,
  sessionCookie,
  testApp,
} from '../../test/helpers.ts';

const DAY = 86_400_000;

test('login sets an HttpOnly session cookie; logout ends the session', async (t) => {
  const app = await testApp(t);
  const user = await createUser(app, { email: 'ann@example.com' });
  const res = await client(app).post('/auth/login', {
    email: ' ANN@example.com ',
    password: PASSWORD,
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().id, user.id);
  assert.match(String(res.headers['set-cookie']), /HttpOnly; SameSite=Lax$/);

  const me = client(app, sessionCookie(res));
  assert.equal((await me.get('/me')).statusCode, 200);
  const out = await me.post('/auth/logout');
  assert.equal(out.statusCode, 204);
  assert.match(String(out.headers['set-cookie']), /Max-Age=0/);
  assert.equal((await me.get('/me')).statusCode, 401);
});

test('the cookie is Secure behind https', async (t) => {
  const app = await testApp(t, { LOOQ_PUBLIC_URL: 'https://looq.example.com' });
  const user = await createUser(app);
  const res = await client(app).post('/auth/login', { email: user.email, password: PASSWORD });
  assert.match(String(res.headers['set-cookie']), /; Secure$/);
});

test('a wrong password and an unknown email look the same', async (t) => {
  const app = await testApp(t);
  const user = await createUser(app);
  for (const email of [user.email, 'nobody@example.com']) {
    const res = await client(app).post('/auth/login', { email, password: 'wrong' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error.code, 'invalid_credentials');
  }
});

test('failed logins are limited per account and address', async (t) => {
  const clock = fakeClock();
  const app = await testApp(t, { LOOQ_LOGIN_RATE_PER_MIN: '2' }, { clock });
  const user = await createUser(app);
  const login = (password: string) =>
    client(app).post('/auth/login', { email: user.email, password });
  await login('a');
  await login('b');
  assert.equal((await login(PASSWORD)).statusCode, 429);
  clock.advance(61_000);
  assert.equal((await login(PASSWORD)).statusCode, 200);
});

test('a disabled user cannot log in and loses sessions', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const before = await admin.get('/users');
  const version = before.json().items.find((u: { id: number }) => u.id === user.id).version;
  const res = await admin.patch(
    `/users/${user.id}`,
    { disabled: true },
    { 'if-match': `"${version}"` },
  );
  assert.equal(res.statusCode, 200);
  assert.equal((await user.get('/me')).statusCode, 401);
  const again = await client(app).post('/auth/login', { email: user.email, password: PASSWORD });
  assert.equal(again.statusCode, 403);
  assert.equal(again.json().error.code, 'user_disabled');
});

test('sessions expire and are extended at most once an hour', async (t) => {
  const clock = fakeClock();
  const app = await testApp(t, { LOOQ_SESSION_DAYS: '1' }, { clock });
  const user = await loginAs(app);
  clock.advance(30 * 60_000);
  assert.equal((await user.get('/me')).headers['set-cookie'], undefined);
  clock.advance(31 * 60_000);
  const refreshed = await user.get('/me');
  assert.match(String(refreshed.headers['set-cookie']), /Max-Age=86400/);
  // extended at 61 minutes: alive a day after login, gone a day after the extension
  clock.advance(DAY - 30 * 60_000);
  assert.equal((await user.get('/me')).statusCode, 200);
  clock.advance(DAY);
  assert.equal((await user.get('/me')).statusCode, 401);
});

test('changing requests need X-Requested-With; the agent route does not', async (t) => {
  const app = await testApp(t);
  const user = await loginAs(app);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/logout',
    headers: { cookie: user.cookie as string },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().error.code, 'csrf_failed');
  const agent = await app.inject({ method: 'POST', url: '/api/v1/metrics', payload: 'v.value 1' });
  assert.equal(agent.statusCode, 401); // the token check, not CSRF
});

/** A login attempt as seen from a given peer address. */
const loginFrom = (
  app: Awaited<ReturnType<typeof testApp>>,
  ip: string,
  email: string,
  password: string,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: ip,
    headers: { 'x-requested-with': 'looq', ...headers },
    payload: { email, password },
  });

test('failing on purpose from one address does not lock the account out for others', async (t) => {
  const app = await testApp(t, { LOOQ_LOGIN_RATE_PER_MIN: '3' });
  const user = await createUser(app);
  for (let i = 0; i < 5; i++) {
    const res = await loginFrom(app, '10.0.0.66', user.email, 'wrong');
    assert.equal(res.statusCode, i < 3 ? 401 : 429);
  }
  assert.equal((await loginFrom(app, '10.0.0.66', user.email, PASSWORD)).statusCode, 429);
  assert.equal((await loginFrom(app, '10.0.0.7', user.email, PASSWORD)).statusCode, 200);
});

test('one address trying many accounts is limited by address', async (t) => {
  const app = await testApp(t, { LOOQ_LOGIN_RATE_PER_MIN: '3' });
  for (let i = 0; i < 3; i++) {
    assert.equal((await loginFrom(app, '10.0.0.66', `n${i}@example.com`, 'x')).statusCode, 401);
  }
  assert.equal((await loginFrom(app, '10.0.0.66', 'n9@example.com', 'x')).statusCode, 429);
});

test('X-Forwarded-For counts only for the proxies LOOQ_TRUST_PROXY trusts', async (t) => {
  const lie = (n: number) => ({ 'x-forwarded-for': `203.0.113.${n}` });
  const direct = await testApp(t, { LOOQ_LOGIN_RATE_PER_MIN: '2' });
  for (let i = 0; i < 3; i++) {
    const res = await loginFrom(direct, '10.0.0.66', 'a@example.com', 'x', lie(i));
    assert.equal(res.statusCode, i < 2 ? 401 : 429, 'a rotating header changes nothing');
  }

  // behind one proxy the last entry is the one the proxy saw; what the client put before it is not believed
  const proxied = await testApp(t, { LOOQ_LOGIN_RATE_PER_MIN: '2', LOOQ_TRUST_PROXY: '1' });
  const via = (n: number) => ({ 'x-forwarded-for': `198.51.100.${n}, 203.0.113.9` });
  for (let i = 0; i < 3; i++) {
    const res = await loginFrom(proxied, '10.0.0.1', 'a@example.com', 'x', via(i));
    assert.equal(res.statusCode, i < 2 ? 401 : 429);
  }
  const other = await loginFrom(proxied, '10.0.0.1', 'a@example.com', 'x', {
    'x-forwarded-for': '198.51.100.1, 203.0.113.10',
  });
  assert.equal(other.statusCode, 401, 'another client address behind the proxy');
});
