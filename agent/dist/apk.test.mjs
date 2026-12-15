// `node --test agent/dist/` : OpenWrt .apk maintainer scripts and build-apk.sh against stub tools.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const apkDir = join(import.meta.dirname, 'apk');

function runScript(name, { token = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-apk-script-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'ln'), '#!/bin/sh\necho "ln $*" >>"$LOG"\n');
  chmodSync(join(bin, 'ln'), 0o755);
  const conf = join(dir, 'etc', 'looq');
  const init = join(dir, 'looq-agent.init');
  const log = join(dir, 'log');
  writeFileSync(log, '');
  writeFileSync(init, `#!/bin/sh\necho "init $*" >>"$LOG"\n`);
  chmodSync(init, 0o755);
  if (token) {
    mkdirSync(conf, { recursive: true });
    writeFileSync(join(conf, 'token'), 'tok-123\n');
  }
  const r = spawnSync('sh', [join(apkDir, name), '0.4.6'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin + delimiter + process.env.PATH,
      LOOQ_CONF_DIR: conf.replaceAll('\\', '/'),
      LOOQ_INIT_SCRIPT: init.replaceAll('\\', '/'),
      LOG: log.replaceAll('\\', '/'),
    },
  });
  return { ...r, conf, log: readFileSync(log, 'utf8') };
}

test('post-install creates directories, links apk_updates, enables service, does not restart without token', () => {
  const r = runScript('post-install');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(r.conf, 'plugins')));
  assert.ok(existsSync(join(r.conf, 'http')));
  assert.match(r.log, /ln -sf \/usr\/share\/looq\/plugins-available\/apk_updates .*\/plugins\/apk_updates/);
  assert.match(r.log, /^init enable$/m);
  assert.doesNotMatch(r.log, /init restart/);
});

test('post-install restarts the service when a token is already present', () => {
  const r = runScript('post-install', { token: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^init enable$/m);
  assert.match(r.log, /^init restart$/m);
});

test('post-upgrade preserves plugin links as left by the administrator and restarts configured agent', () => {
  const r = runScript('post-upgrade', { token: true });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /^ln /m);
  assert.match(r.log, /^init restart$/m);
});

test('pre-deinstall stops and disables the service while keeping /etc/looq', () => {
  const r = runScript('pre-deinstall', { token: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^init stop$/m);
  assert.match(r.log, /^init disable$/m);
  assert.equal(readFileSync(join(r.conf, 'token'), 'utf8'), 'tok-123\n');
});

test('build-apk.sh stages expected files and invokes apk mkpkg with OpenWrt metadata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'looq-build-apk-'));
  const binDir = join(dir, 'bin');
  mkdirSync(binDir);
  const fakeBin = join(dir, 'looq-agent-bin');
  writeFileSync(fakeBin, '#!/bin/sh\n');
  const outApk = join(dir, 'out', 'looq-agent_0.4.6_x86_64.apk');
  const log = join(dir, 'log');
  writeFileSync(log, '');
  writeFileSync(
    join(binDir, 'apk'),
    `#!/bin/sh
echo "args: $*" >>"$LOG"
files=
while [ $# -gt 0 ]; do
  if [ "$1" = "--files" ]; then files=$2; shift; fi
  shift
done
(cd "$files" && find . -type f | sort) >>"$LOG"
`,
  );
  chmodSync(join(binDir, 'apk'), 0o755);

  const r = spawnSync(
    'sh',
    [
      'dist/build-apk.sh',
      '0.4.6',
      'x86_64',
      fakeBin.replaceAll('\\', '/'),
      outApk.replaceAll('\\', '/'),
    ],
    {
      cwd: join(import.meta.dirname, '..'),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: binDir + delimiter + process.env.PATH,
        LOG: log.replaceAll('\\', '/'),
      },
    },
  );
  assert.equal(r.status, 0, r.stderr);
  const recorded = readFileSync(log, 'utf8');
  assert.match(recorded, /--info name:looq-agent/);
  assert.match(recorded, /--info version:0\.4\.6/);
  assert.match(recorded, /--info arch:x86_64/);
  assert.match(recorded, /--info depends:ca-bundle/);
  assert.match(recorded, /--script post-install:dist\/apk\/post-install/);
  assert.match(recorded, /--script post-upgrade:dist\/apk\/post-upgrade/);
  assert.match(recorded, /--script pre-deinstall:dist\/apk\/pre-deinstall/);
  for (const rel of [
    './etc/init.d/looq-agent',
    './lib/upgrade/keep.d/looq-agent',
    './usr/sbin/looq-agent',
    './usr/share/looq/plugins-available/apk_updates',
    './usr/share/looq/plugins-available/http',
  ]) {
    assert.ok(recorded.includes(rel), `missing staged file ${rel} in:\n${recorded}`);
  }
});
