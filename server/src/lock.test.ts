import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../test/helpers.ts';
import { removePid, runningPid, writePid } from './lock.ts';

test('the pid file says whether a server is running', () => {
  const dir = tempDir();
  assert.equal(runningPid(dir), null, 'no file');
  writePid(dir);
  assert.equal(runningPid(dir), process.pid);
  removePid(dir);
  assert.equal(runningPid(dir), null);
  writeFileSync(join(dir, 'hub.pid'), 'junk');
  assert.equal(runningPid(dir), null, 'garbage');
  writeFileSync(join(dir, 'hub.pid'), '2147483000');
  assert.equal(runningPid(dir), null, 'a stale pid is not a running server');
});
