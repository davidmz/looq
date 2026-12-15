import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'plugins', 'apk_updates');

function run(output = '', options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-apk-updates-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const log = join(dir, 'log');
  writeFileSync(log, '');
  writeFileSync(join(dir, 'out'), output);
  if (!options.noApk) {
    writeFileSync(
      join(bin, 'apk'),
      `#!/bin/sh\necho "apk $*" >>"$LOG"\ncat "$FIXTURE/out"\nexit ${options.fail ? 1 : 0}\n`,
    );
    chmodSync(join(bin, 'apk'), 0o755);
  }
  const r = spawnSync('sh', [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: options.noApk ? process.env.PATH : bin + delimiter + process.env.PATH,
      FIXTURE: dir.replaceAll('\\', '/'),
      LOG: log.replaceAll('\\', '/'),
      ...options.env,
    },
  });
  return { ...r, log: readFileSync(log, 'utf8') };
}

test('emits package_updates report in software category with parsed versions and change types', () => {
  const fixture = [
    'Installed:                                Available:',
    'busybox-1.38.0-r8                       < 1.38.0-r9 ',
    'libcrypto3-3.5.9-r1                     < 3.5.10-r0 ',
    'alpine-baselayout-3.7.2-r1              < 3.8.0-r0 ',
    'foo-2-bar-1.0.0-r1                      < 2.0.0-r0 ',
    'luci-app-firewall-25.340.26705~a1b2c-r1 < 25.341.10000~d3e4f-r1 ',
    'kmod-nf-nat6-6.6.73-r1                  < 6.6.74-r1 ',
  ].join('\n') + '\n';
  const r = run(fixture);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    [
      'report package_updates',
      'title Package Updates',
      'category software',
      'interval 3600',
      'cols Package\tCurrent\tAvailable\tChange\tSTATUS',
      'row alpine-baselayout\t3.7.2-r1\t3.8.0-r0\tMinor\tOK',
      'row busybox\t1.38.0-r8\t1.38.0-r9\tRevision\tOK',
      'row foo-2-bar\t1.0.0-r1\t2.0.0-r0\tMajor\tOK',
      'row kmod-nf-nat6\t6.6.73-r1\t6.6.74-r1\tPatch\tOK',
      'row libcrypto3\t3.5.9-r1\t3.5.10-r0\tPatch\tOK',
      'row luci-app-firewall\t25.340.26705~a1b2c-r1\t25.341.10000~d3e4f-r1\tOther\tOK',
    ].join('\n') + '\n',
  );
  assert.match(r.log, /apk version -l < --cache-max-age 360/);
});

test('emits header only when no packages are upgradable', () => {
  const r = run('Installed:                                Available:\n');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    'report package_updates\ntitle Package Updates\ncategory software\ninterval 3600\ncols Package\tCurrent\tAvailable\tChange\tSTATUS\n',
  );
});

test('respects LOOQ_APK_UPDATES_CACHE_MAX_AGE', () => {
  const r = run('', { env: { LOOQ_APK_UPDATES_CACHE_MAX_AGE: '60' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /apk version -l < --cache-max-age 60/);
});

test('fails without printing report header when apk exits non-zero', () => {
  const r = run('', { fail: true });
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
});

test('exits quietly when apk is not installed', () => {
  const r = run('', { noApk: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
});
