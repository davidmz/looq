import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir, testApp } from '../test/helpers.ts';

function file(dir: string, name: string, contents: string) {
  const path = join(dir, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, contents);
}

test('web files, SPA fallback, assets, ETags, HEAD, traversal and API 404s', async (t) => {
  const web = tempDir();
  file(web, 'index.html', '<main>app</main>');
  file(web, 'about/index.html', 'exact file');
  file(web, 'assets/app.js', 'console.log(1)');
  const app = await testApp(t, { LOOQ_WEB_DIR: web });

  const root = await app.inject({ url: '/' });
  assert.equal(root.statusCode, 200);
  assert.equal(root.body, '<main>app</main>');
  assert.equal(root.headers['cache-control'], 'no-cache');
  assert.match(String(root.headers['content-type']), /text\/html/);

  const exact = await app.inject({ url: '/about/index.html' });
  assert.equal(exact.body, 'exact file');
  assert.equal((await app.inject({ url: '/missing/route' })).body, '<main>app</main>');

  const asset = await app.inject({ url: '/assets/app.js' });
  assert.equal(asset.body, 'console.log(1)');
  assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');
  const etag = String(asset.headers.etag ?? '');
  assert.match(etag, /^W\/"[0-9a-f]+-[0-9a-f]+"$/);
  assert.equal((await app.inject({ url: '/assets/missing.js' })).statusCode, 404);
  assert.equal(
    (await app.inject({ url: '/assets/app.js', headers: { 'if-none-match': etag } })).statusCode,
    304,
  );
  const head = await app.inject({ method: 'HEAD', url: '/assets/app.js' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers.etag, asset.headers.etag);
  assert.equal(head.headers['content-length'], String(Buffer.byteLength('console.log(1)')));

  assert.equal((await app.inject({ url: '/assets/..%2f..%2fsecret' })).statusCode, 400);
  assert.equal((await app.inject({ url: '/assets/..%2findex.html' })).statusCode, 400);
  assert.equal((await app.inject({ url: '/%00' })).statusCode, 400);
  assert.equal((await app.inject({ url: '/%ZZ' })).statusCode, 400);
  assert.equal((await app.inject({ url: '/api/v1/not-here' })).statusCode, 404);
  assert.deepEqual((await app.inject({ url: '/api/v1/not-here' })).json().error.code, 'not_found');
});

test('agent downloads are uncached, use the requested MIME types, and never fall back', async (t) => {
  const agent = tempDir();
  file(agent, 'latest', 'v1.2.3');
  file(agent, 'looq-agent.sh', '#!/bin/sh');
  file(agent, 'looq-agent.exe', 'binary');
  const app = await testApp(t, { LOOQ_AGENT_DIR: agent });

  const latest = await app.inject({ url: '/agent/latest' });
  assert.equal(latest.body, 'v1.2.3');
  assert.equal(latest.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(latest.headers['cache-control'], 'no-cache');
  const latestEtag = String(latest.headers.etag ?? '');
  assert.equal(
    (await app.inject({ url: '/agent/latest', headers: { 'if-none-match': latestEtag } }))
      .statusCode,
    304,
  );
  assert.equal(
    (await app.inject({ url: '/agent/looq-agent.sh' })).headers['content-type'],
    'text/plain; charset=utf-8',
  );
  assert.equal(
    (await app.inject({ url: '/agent/looq-agent.exe' })).headers['content-type'],
    'application/vnd.microsoft.portable-executable',
  );
  assert.equal((await app.inject({ url: '/agent/missing' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/agent/..%2f..%2fsecret' })).statusCode, 400);
  assert.equal((await app.inject({ url: '/some/path' })).statusCode, 404);
});

test('without webDir, non-agent routes use the common not-found response', async (t) => {
  const agent = tempDir();
  file(agent, 'latest', 'current');
  const app = await testApp(t, { LOOQ_AGENT_DIR: agent });
  const missing = await app.inject({ url: '/index.html' });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, 'not_found');
  assert.equal((await app.inject({ url: '/agent/latest' })).body, 'current');
});

test('agent routes return 404 when agentDir is unset, even with webDir', async (t) => {
  const web = tempDir();
  file(web, 'index.html', '<main>app</main>');
  const app = await testApp(t, { LOOQ_WEB_DIR: web });
  const response = await app.inject({ url: '/agent/latest' });
  assert.equal(response.statusCode, 404);
  assert.notEqual(response.body, '<main>app</main>');
});
