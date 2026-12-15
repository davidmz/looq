// `node --test agent/dist/` : the CryptSvc handles plugin. Windows only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'plugins', 'cryptsvc.ps1');
const skip = process.platform !== 'win32' && 'Windows only';

function run(file) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.replace(/\r/g, '');
}

test('prints the handle count of the running service', { skip }, () => {
  const out = run(script);
  assert.match(out, /^graph cryptsvc\n/);
  assert.match(out, /^handles\.value [1-9][0-9]*$/m);
});

test('a stopped service gives U', { skip }, () => {
  // a stopped service has ProcessId 0; Get-Process -Id 0 would be the Idle process
  const harness = join(mkdtempSync(join(tmpdir(), 'looq-cryptsvc-')), 'h.ps1');
  writeFileSync(harness, `function Get-CimInstance { [pscustomobject]@{ ProcessId = 0 } }\n. '${script}'\n`);
  assert.match(run(harness), /^handles\.value U$/m);
});
