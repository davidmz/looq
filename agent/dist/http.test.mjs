// `node --test agent/dist/` : the http plugin against a local server, with curl from PATH.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'plugins', 'http');
const fwd = (p) => p.replaceAll('\\', '/');

/** The plugin under the name `name` with `conf` as its curl config; resolves to the run's result. */
function run(name, conf) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-http-'));
  copyFileSync(script, join(dir, name)); // a copy names it as a symlink would
  if (conf !== null) writeFileSync(join(dir, `${name.replace(/\..*/, '')}.curl`), conf);
  return new Promise((resolve) => {
    // async: the server answers on this same event loop
    const p = spawn('sh', [fwd(join(dir, name))], { env: { ...process.env, LOOQ_HTTP_CONF: fwd(dir) } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

async function server(t, handler) {
  const s = createServer(handler);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => s.close());
  return `http://127.0.0.1:${s.address().port}`;
}

test('prints the body and sends the header from the config', async (t) => {
  let auth;
  const url = await server(t, (req, res) => {
    auth = req.headers.authorization;
    res.end('graph shop_sales\navg_check.value 12.5\n');
  });
  const r = await run('shop', `url = "${url}/looq"\nheader = "Authorization: Bearer s3cret"\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'graph shop_sales\navg_check.value 12.5\n');
  assert.equal(auth, 'Bearer s3cret');
});

test('an HTTP error or a missing config fails the run', async (t) => {
  const url = await server(t, (req, res) => {
    res.statusCode = 500;
    res.end('avg_check.value 0\n');
  });
  let r = await run('shop', `url = "${url}"\n`);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');

  r = await run('stock.sh', null); // the extension is not part of the config name
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /cannot read .*\/stock\.curl/);
});
