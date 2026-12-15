// `node --test scripts/` : deploy/offsite/offsite-backup.sh against fake restic, curl and date that log their calls.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';

const script = resolve('deploy/offsite/offsite-backup.sh');
const skip = spawnSync('sh', ['-c', 'true']).error ? 'sh is not installed' : false;

/** Runs the script; `fail` names the restic subcommand that exits 1. Returns the exit code and the logged calls. */
function run(t, { day = '3', fail = '', env = {} } = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'looq-offsite-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const log = join(bin, 'calls.log');
  const fake = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake('restic', `[ "$1" != '${fail}' ]`);
  fake('curl', '');
  fake('date', `echo ${day}`);
  const r = spawnSync('sh', [script], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, ...env },
  });
  let calls = [];
  try {
    calls = readFileSync(log, 'utf8').trim().split('\n');
  } catch {}
  return { status: r.status, calls };
}

test('backs up /srv/looq and the .env, forgets old snapshots, no prune on weekdays', { skip }, (t) => {
  const { status, calls } = run(t, { env: { HC_URL: '' } });
  assert.equal(status, 0);
  assert.deepEqual(calls, ['restic backup /srv/looq /opt/looq/.env', 'restic forget --keep-within 30d', 'date +%u']);
});

test('on Sunday prunes and checks; LOOQ_DIR moves the .env; healthchecks gets start and success', { skip }, (t) => {
  const hc = 'https://hc.example/abc';
  const { status, calls } = run(t, { day: '7', env: { LOOQ_DIR: '/srv/app', HC_URL: hc } });
  assert.equal(status, 0);
  assert.deepEqual(
    calls.filter((c) => !c.startsWith('date')),
    [
      `curl -fsS -m 10 --retry 3 -o /dev/null ${hc}/start`,
      'restic backup /srv/looq /srv/app/.env',
      'restic forget --keep-within 30d',
      'restic prune',
      'restic check',
      `curl -fsS -m 10 --retry 3 -o /dev/null ${hc}`,
    ],
  );
});

test('a failed backup stops the script and reports /fail', { skip }, (t) => {
  const hc = 'https://hc.example/abc';
  const { status, calls } = run(t, { fail: 'backup', env: { HC_URL: hc } });
  assert.notEqual(status, 0);
  assert.equal(calls.at(-1), `curl -fsS -m 10 --retry 3 -o /dev/null ${hc}/fail`);
  assert.ok(!calls.some((c) => c.startsWith('restic forget')));
});
