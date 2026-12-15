import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeClock, ifMatch, loginAs, testApp } from '../../test/helpers.ts';
import { ENROLL_TTL_SEC } from './enroll.ts';

type App = Awaited<ReturnType<typeof testApp>>;

const enroll = (app: App, code: string) =>
  app.inject({ method: 'POST', url: '/api/v1/enroll', payload: { code } });

const sendMetrics = (app: App, token: string) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/metrics',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
    payload: 'graph g\nv.value 1',
  });

async function setup(t: Parameters<typeof testApp>[0], env: Record<string, string> = {}) {
  const clock = fakeClock();
  const app = await testApp(t, env, { clock });
  const admin = await loginAs(app, 'admin');
  const created = (await admin.post('/hosts', { name: 'db1' })).json();
  const issue = async () => (await admin.post(`/hosts/${created.host.id}/enroll`)).json();
  return { app, admin, clock, host: created.host, firstToken: created.token as string, issue };
}

test('a code is exchanged for a working token once, and the old token stops', async (t) => {
  const { app, issue, firstToken } = await setup(t);
  const { code } = await issue();
  const res = await enroll(app, code);
  assert.equal(res.statusCode, 200);
  const token = res.json().token as string;
  assert.notEqual(token, firstToken);
  assert.equal((await sendMetrics(app, token)).statusCode, 200);
  assert.equal((await sendMetrics(app, firstToken)).statusCode, 401);
  // spent: the same command pasted again gets nothing
  assert.equal((await enroll(app, code)).statusCode, 404);
});

test('a code expires after the ttl', async (t) => {
  const { app, issue, clock } = await setup(t);
  const { code, expiresAt } = await issue();
  assert.equal(expiresAt, clock.now() / 1000 + ENROLL_TTL_SEC);
  clock.advance((ENROLL_TTL_SEC + 1) * 1000);
  assert.equal((await enroll(app, code)).statusCode, 404);
});

test('a new code replaces the unused older one', async (t) => {
  const { app, issue } = await setup(t);
  const first = (await issue()).code;
  const second = (await issue()).code;
  assert.equal((await enroll(app, first)).statusCode, 404);
  assert.equal((await enroll(app, second)).statusCode, 200);
});

test('unknown, spent and expired codes get the same answer', async (t) => {
  const { app, issue, clock } = await setup(t);
  const spent = (await issue()).code;
  await enroll(app, spent);
  const expired = (await issue()).code;
  clock.advance((ENROLL_TTL_SEC + 1) * 1000);
  const answers = await Promise.all(['nope', spent, expired].map((c) => enroll(app, c)));
  assert.deepEqual(new Set(answers.map((r) => r.body)).size, 1);
  assert.equal(answers[0]?.statusCode, 404);
});

test('a deleted or archived host cannot be enrolled', async (t) => {
  const { app, admin, host, issue } = await setup(t);
  const { code } = await issue();
  const got = await admin.get(`/hosts/${host.id}`);
  const patched = await admin.patch(`/hosts/${host.id}`, { archived: true }, ifMatch(got));
  assert.equal(patched.statusCode, 200);
  assert.equal((await enroll(app, code)).statusCode, 404);
});

test('only an administrator with manage_hosts can issue a code', async (t) => {
  const { app, host } = await setup(t);
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/hosts/${host.id}/enroll`,
    headers: { 'x-requested-with': 'test' },
  });
  assert.equal(res.statusCode, 401);
});

test('failed attempts from one address are limited', async (t) => {
  const { app, issue } = await setup(t, { LOOQ_LOGIN_RATE_PER_MIN: '3' });
  for (let i = 0; i < 3; i++) assert.equal((await enroll(app, `bad${i}`)).statusCode, 404);
  const { code } = await issue();
  assert.equal((await enroll(app, code)).statusCode, 429);
});
