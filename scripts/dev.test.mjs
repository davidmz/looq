// `node --test scripts/` : the dev environment refuses to start over a running one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';

test('it does not start a second environment when the Hub already answers', async () => {
  const hub = createServer((_, res) => res.end('ok'));
  await new Promise((resolve) => hub.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${hub.address().port}`;
  const child = spawn('node', ['scripts/dev.mjs'], { env: { ...process.env, LOOQ_DEV_HUB: url } });
  let err = '';
  child.stderr.on('data', (d) => {
    err += d;
  });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  hub.close();
  assert.equal(code, 1);
  assert.match(err, /already answers/);
});
