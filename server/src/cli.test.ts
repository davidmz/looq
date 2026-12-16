import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REQUIRED_ENV, tempDir, testApp } from '../test/helpers.ts';
import { run } from './cli.ts';

const capture = () => {
  const lines: string[] = [];
  return { lines, out: (l: string) => lines.push(l) };
};

test('without a command the CLI prints help', async () => {
  const { lines, out } = capture();
  assert.equal(await run([], {}, out), 0);
  assert.match(lines.join('\n'), /host add <name>/);
  assert.equal(await run(['nope'], {}, out), 1);
});

test('host add prints a token the hub accepts; host list shows the host', async (t) => {
  const dir = tempDir();
  const env = { ...REQUIRED_ENV, LOOQ_DATA_DIR: dir };
  const { lines, out } = capture();
  assert.equal(await run(['host', 'add', 'db', 'one'], env, out), 0);
  const token = lines[2] as string;
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);

  const app = await testApp(t, { LOOQ_DATA_DIR: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/metrics',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
    payload: 'load.value 1\n'.replace(/^/, 'graph load\n'),
  });
  assert.equal(res.statusCode, 200);

  const list = capture();
  assert.equal(await run(['host', 'list'], env, list.out), 0);
  assert.match(list.lines[0] as string, /^[0-9a-z]{10} {2}db one {2}- {2}last seen 20/);
});

test('a bad configuration is reported, not thrown', async () => {
  const { lines, out } = capture();
  assert.equal(await run(['host', 'list'], {}, out), 1);
  assert.match(lines[0] as string, /LOOQ_PUBLIC_URL: required/);
});
