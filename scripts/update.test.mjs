// `node --test scripts/update.test.mjs` : deploy/update.sh against fake curl and docker that log their calls.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const scriptSrc = resolve('deploy/update.sh');
const composeSrc = resolve('deploy/docker-compose.yml');
const skip = spawnSync('sh', ['-c', 'true']).error ? 'sh is not installed' : false;

function run(t, { args = [], current = '0.4.0', latest = '0.4.2', failDocker = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'looq-update-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const bin = join(root, 'bin');
  const app = join(root, 'app');
  mkdirSync(bin);
  mkdirSync(app);

  const script = join(app, 'update.sh');
  const compose = join(app, 'docker-compose.yml');
  copyFileSync(scriptSrc, script);
  chmodSync(script, 0o755);
  writeFileSync(
    compose,
    readFileSync(composeSrc, 'utf8').replace(/looq-(server|web):[^\s]+/g, `looq-$1:${current}`),
  );

  const log = join(root, 'calls.log');
  writeFileSync(log, '');

  const fake = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake('curl', `printf '%s' "https://github.com/davidmz/looq/releases/tag/v${latest}"`);
  fake('docker', `[ "$2" != '${failDocker}' ]`);

  const r = spawnSync('sh', ['-c', 'PATH="$(cd ../bin && pwd):$PATH" exec sh ./update.sh "$@"', 'sh', ...args], {
    cwd: app,
    encoding: 'utf8',
  });
  const raw = readFileSync(log, 'utf8').trim();
  const calls = raw ? raw.split('\n') : [];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls, compose: readFileSync(compose, 'utf8') };
}

test('updates docker-compose.yml to latest GitHub release, backs up, pulls, and restarts', { skip }, (t) => {
  const { status, calls, compose } = run(t, { current: '0.4.0', latest: '0.4.2' });
  assert.equal(status, 0);
  assert.match(compose, /image: ghcr\.io\/davidmz\/looq-server:0\.4\.2\b/);
  assert.match(compose, /image: ghcr\.io\/davidmz\/looq-web:0\.4\.2\b/);
  assert.deepEqual(calls, [
    'curl -fsS -o /dev/null -w %{redirect_url} https://github.com/davidmz/looq/releases/latest',
    'docker compose exec -T server looq backup',
    'docker compose pull',
    'docker compose up -d --wait',
  ]);
});

test('accepts an explicit version argument (with or without leading v) without calling curl', { skip }, (t) => {
  const { status, calls, compose } = run(t, { args: ['v0.5.0'], current: '0.4.0' });
  assert.equal(status, 0);
  assert.match(compose, /image: ghcr\.io\/davidmz\/looq-server:0\.5\.0\b/);
  assert.match(compose, /image: ghcr\.io\/davidmz\/looq-web:0\.5\.0\b/);
  assert.deepEqual(calls, [
    'docker compose exec -T server looq backup',
    'docker compose pull',
    'docker compose up -d --wait',
  ]);
});

test('does nothing when already on the target version', { skip }, (t) => {
  const { status, stdout, calls } = run(t, { current: '0.4.2', latest: '0.4.2' });
  assert.equal(status, 0);
  assert.match(stdout, /Already on 0\.4\.2/);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith('curl '));
});

test('restores docker-compose.yml if docker compose pull fails', { skip }, (t) => {
  const { status, calls, compose } = run(t, { args: ['9.9.9'], current: '0.4.1', failDocker: 'pull' });
  assert.notEqual(status, 0);
  assert.match(compose, /image: ghcr\.io\/davidmz\/looq-server:0\.4\.1\b/);
  assert.match(compose, /image: ghcr\.io\/davidmz\/looq-web:0\.4\.1\b/);
  assert.ok(!calls.some((c) => c.includes('up -d')));
});

test('rejects an invalid version before running backup or modifying compose', { skip }, (t) => {
  const { status, calls, compose } = run(t, { args: ['not-a-version'], current: '0.4.1' });
  assert.notEqual(status, 0);
  assert.deepEqual(calls, []);
  assert.match(compose, /image: ghcr\.io\/davidmz\/looq-server:0\.4\.1\b/);
});
