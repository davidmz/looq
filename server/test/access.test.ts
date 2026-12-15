// Route sweep: the route list comes from the API contract, so a new route is checked on its own.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateOpenApi } from '../src/openapi.ts';
import { loginAs, testApp } from './helpers.ts';

/** Routes open without login. Any other anonymous request is a 401. */
const PUBLIC = new Set([
  'GET /api/v1/healthz',
  'GET /api/v1/server-info',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/logout',
  'POST /api/v1/auth/invite/check',
  'POST /api/v1/auth/invite/accept',
  'POST /api/v1/auth/password-reset',
  'POST /api/v1/auth/password-reset/confirm',
]);

/** The agent protocol: a Bearer token or an install code, no session. */
const AGENT = new Set(['POST /api/v1/metrics', 'POST /api/v1/enroll']);

async function routes() {
  const spec = JSON.parse(await generateOpenApi()) as { paths: Record<string, object> };
  return Object.entries(spec.paths).flatMap(([path, ops]) =>
    Object.keys(ops).map((method) => ({ method: method.toUpperCase(), path })),
  );
}

const fill = (path: string) => path.replace(/\{[^}]+\}/g, '1');

test('every route but the public and agent ones needs a session', async (t) => {
  const app = await testApp(t);
  const open: string[] = [];
  for (const { method, path } of await routes()) {
    const key = `${method} ${path}`;
    if (PUBLIC.has(key) || AGENT.has(key)) continue;
    const res = await app.inject({
      method: method as 'GET',
      url: fill(path),
      headers: { 'x-requested-with': 'looq' },
    });
    if (res.statusCode !== 401) open.push(`${key} → ${res.statusCode}`);
  }
  assert.deepEqual(open, []);
});

test('the lists of public and agent routes match real routes', async () => {
  const all = new Set((await routes()).map((r) => `${r.method} ${r.path}`));
  for (const key of [...PUBLIC, ...AGENT]) assert.ok(all.has(key), key);
});

test('only auth/permissions.ts knows role names: routes ask can()', () => {
  const offenders: string[] = [];
  for (const file of readdirSync(join(import.meta.dirname, '../src'), { recursive: true })) {
    const name = String(file).replaceAll('\\', '/');
    if (!name.endsWith('.ts') || name.endsWith('.test.ts') || name === 'auth/permissions.ts')
      continue;
    const text = readFileSync(join(import.meta.dirname, '../src', name), 'utf8');
    if (/role\s*[!=]==|[!=]==\s*['"]admin['"]/.test(text)) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});

test('a host or group the user cannot see is a 404 on every route of it', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const group = (await admin.post('/groups', { name: 'prod' })).json();
  const host = (await admin.post('/hosts', { name: 'db1', groupId: group.id })).json().host;
  const ids: Record<string, string> = { hosts: host.id, groups: group.id };
  const leaks: string[] = [];
  let checked = 0;
  for (const { method, path } of await routes()) {
    const kind = path.split('/')[3] as string;
    if (!path.includes('{id}') || !ids[kind]) continue;
    const url = path
      .replace('/api/v1', '')
      .replace('{id}', ids[kind] as string)
      .replace('{userId}', String(user.id))
      .replace('{key}', 'g')
      .replace('{field}', 'v');
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: { cookie: user.cookie as string, 'x-requested-with': 'looq' },
      payload: {},
    });
    checked++;
    if (res.statusCode !== 404) leaks.push(`${method} ${path} → ${res.statusCode}`);
  }
  assert.deepEqual(leaks, []);
  assert.ok(checked >= 10, `only ${checked} routes checked`);
});

test('a graph outside the user scope is a 404 on every graph route', async (t) => {
  const app = await testApp(t);
  const admin = await loginAs(app, 'admin');
  const user = await loginAs(app);
  const { host, token } = (await admin.post('/hosts', { name: 'db1' })).json();
  await app.inject({
    method: 'POST',
    url: '/api/v1/metrics',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
    payload: 'graph g\ncategory system\nv.value 1\n',
  });
  await admin.put(`/hosts/${host.id}/access/${user.id}`, { categories: ['disk'] });
  const leaks: string[] = [];
  for (const { method, path } of await routes()) {
    if (!path.includes('{key}')) continue;
    const url = path.replace('{id}', host.id).replace('{key}', 'g').replace('{field}', 'v');
    const res = await app.inject({
      method: method as 'GET',
      url,
      headers: { cookie: user.cookie as string, 'x-requested-with': 'looq' },
      payload: {},
    });
    if (res.statusCode !== 404) leaks.push(`${method} ${path} → ${res.statusCode}`);
  }
  assert.deepEqual(leaks, []);
  const data = await user.get(`/hosts/${host.id}/data?graph=g`);
  assert.equal(data.statusCode, 404);
});
