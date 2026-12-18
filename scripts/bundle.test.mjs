import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildBundle } from './build-bundle.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const node = process.execPath;

function runNode(args, cwd, env) {
  const result = spawnSync(node, args, { cwd, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

async function availablePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test('portable bundle runs the CLI, serves the UI, and creates a backup', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'looq-bundle-test-'));
  let child;
  let childExit;
  try {
    const outputDir = join(tempRoot, 'dist');
    const archive = await buildBundle({ outDir: outputDir });
    const extractedDir = join(tempRoot, 'extracted');
    await mkdir(extractedDir);
    const tar = spawnSync('tar', ['-xzf', relative(tempRoot, archive), '-C', 'extracted'], {
      cwd: tempRoot,
      encoding: 'utf8',
    });
    if (tar.error) throw tar.error;
    assert.equal(tar.status, 0, tar.stderr);

    const bundleDir = join(extractedDir, 'looq-hub');
    const { version } = JSON.parse(await readFile(join(repoRoot, 'server', 'package.json'), 'utf8'));
    const versionResult = runNode(['looq-hub.mjs', '--version'], bundleDir);
    assert.equal(versionResult.status, 0, versionResult.stderr);
    assert.equal(versionResult.stdout.trim(), version);

    const helpResult = runNode(['looq-hub.mjs', '--help'], bundleDir);
    assert.equal(helpResult.status, 0, helpResult.stderr);
    assert.match(helpResult.stdout, /Usage: looq/);

    const port = await availablePort();
    const env = {
      ...process.env,
      LOOQ_DATA_DIR: join(tempRoot, 'data'),
      LOOQ_SECRET_KEY: randomSecret(),
      LOOQ_PUBLIC_URL: `http://127.0.0.1:${port}`,
      LOOQ_PORT: String(port),
    };
    delete env.LOOQ_WEB_DIR;
    const stderr = [];
    child = spawn(node, ['looq-hub.mjs'], { cwd: bundleDir, env, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    childExit = once(child, 'exit');

    const origin = `http://127.0.0.1:${port}`;
    let health;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`server exited early: ${stderr.join('')}`);
      }
      try {
        health = await fetch(`${origin}/api/v1/healthz`);
        break;
      } catch {
        await delay(100);
      }
    }
    assert.ok(health, `server did not become ready: ${stderr.join('')}`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('content-type')?.split(';')[0], 'application/json');
    assert.equal(typeof (await health.json()), 'object');

    const home = await fetch(origin);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(home.headers.get('cache-control'), 'no-cache');
    assert.match(await home.text(), /<div id="root">/);

    const spa = await fetch(`${origin}/hosts/abc`);
    assert.equal(spa.status, 200);
    assert.match(spa.headers.get('content-type') ?? '', /text\/html/);

    const asset = await fetch(`${origin}/assets/nonexistent.js`);
    assert.equal(asset.status, 404);
    assert.doesNotMatch(asset.headers.get('content-type') ?? '', /text\/html/);

    const missingApi = await fetch(`${origin}/api/v1/nonexistent`);
    assert.equal(missingApi.status, 404);
    const missingApiBody = await missingApi.json();
    assert.equal(missingApiBody.error?.code, 'not_found');

    const backup = runNode(['looq-hub.mjs', 'backup'], bundleDir, env);
    assert.equal(backup.status, 0, backup.stderr || backup.stdout);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExit, delay(5000)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await childExit;
      }
    }
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function randomSecret() {
  return randomBytes(32).toString('base64');
}
