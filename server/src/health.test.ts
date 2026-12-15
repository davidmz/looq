import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testApp } from '../test/helpers.ts';
import { SERVER_VERSION } from './version.ts';

test('healthz reports versions', async (t) => {
  const app = await testApp(t);
  const res = await app.inject({ method: 'GET', url: '/api/v1/healthz' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { status: 'ok', version: SERVER_VERSION, apiVersion: '1' });
});

test('requests are not logged, only errors', async (t) => {
  const lines: string[] = [];
  const app = await testApp(t, {}, { logger: { stream: { write: (l) => lines.push(l) } } });
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/healthz' })).statusCode, 200);
  app.log.info('probe');
  assert.deepEqual(
    lines.map((l) => JSON.parse(l).msg),
    ['probe'],
    'the logger works, yet no "incoming request" or "request completed"',
  );
});

test('server-info needs no login', async (t) => {
  const app = await testApp(t);
  const res = await app.inject({ method: 'GET', url: '/api/v1/server-info' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().apiVersion, '1');
});

test('unknown routes answer in the common error format', async (t) => {
  const app = await testApp(t);
  const res = await app.inject({ method: 'GET', url: '/api/v1/nope' });
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().error.code, 'not_found');
});
