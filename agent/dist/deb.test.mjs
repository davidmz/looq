// `node --test agent/dist/` : the .deb maintainer scripts against stub commands. Every command that
// would change the system (useradd, install, rm, userdel) is a stub that only records its arguments.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const stubs = {
  getent: '[ "$HAVE_USER" = 1 ]',
  useradd: 'echo "useradd $*" >>"$LOG"',
  userdel: 'echo "userdel $*" >>"$LOG"',
  install: 'echo "install $*" >>"$LOG"',
  rm: 'echo "rm $*" >>"$LOG"',
  deluser: 'echo "deluser $*" >>"$LOG"; exit 127',
  adduser: 'echo "adduser $*" >>"$LOG"; exit 127',
  ln: 'echo "ln $*" >>"$LOG"',
  systemctl: 'echo "systemctl $*" >>"$LOG"; [ "$1 $FAIL_START" != "start 1" ]',
};

/** `arg` is the action, or [action, old version] as dpkg passes them; `systemd` makes the system run systemd. */
function run(script, arg, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-deb-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const log = join(dir, 'log');
  writeFileSync(log, '');
  const systemd = join(dir, 'systemd');
  if (env.SYSTEMD === '1') mkdirSync(systemd);
  const r = spawnSync('sh', [join(import.meta.dirname, 'deb', script), ...[].concat(arg)], {
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH, LOG: log, LOOQ_SYSTEMD_DIR: systemd, ...env },
  });
  return { ...r, log: readFileSync(log, 'utf8') };
}

test('postinst creates the user with useradd (adduser is missing on minimal images) and the directories', () => {
  const r = run('postinst', 'configure');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /useradd --system --user-group --no-create-home --shell \/usr\/sbin\/nologin looq/);
  assert.match(r.log, /install -d -m 0755 \/etc\/looq \/etc\/looq\/plugins/);
  assert.doesNotMatch(r.log, /adduser/);
});

test('postinst keeps an existing user', () => {
  const r = run('postinst', 'configure', { HAVE_USER: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /useradd/);
});

test('postinst does nothing on other actions', () => {
  assert.equal(run('postinst', 'abort-upgrade').log, '');
});

test('remove keeps the config and the user', () => {
  const r = run('postrm', 'remove');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /rm |userdel/);
});

test('purge erases /etc/looq and the user with userdel', () => {
  const r = run('postrm', 'purge');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /rm -rf \/etc\/looq/);
  assert.match(r.log, /userdel looq/);
  assert.doesNotMatch(r.log, /deluser/);
});

const LINK = 'ln -sf /usr/share/looq/plugins-available/docker /etc/looq/plugins/docker';

test('a first install links the default plugins and enables the Docker names timer', () => {
  const r = run('postinst', 'configure', { SYSTEMD: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /install -d -m 0750 -g looq \/var\/lib\/looq/);
  assert.ok(r.log.includes(LINK), r.log);
  assert.match(r.log, /ln -sf \/usr\/share\/looq\/plugins-available\/apt_updates \/etc\/looq\/plugins\/apt_updates/);
  assert.match(r.log, /ln -sf \/usr\/share\/looq\/plugins-available\/reboot_required \/etc\/looq\/plugins\/reboot_required/);
  assert.match(r.log, /systemctl enable --now looq-docker-names\.timer/);
});

test('an upgrade keeps the plugin link as the administrator left it', () => {
  const r = run('postinst', ['configure', '0.2.1'], { SYSTEMD: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /^ln /m);
  assert.match(r.log, /install -d -m 0750 -o looq -g looq \/var\/lib\/looq\/apt-updates/);
  assert.match(r.log, /systemctl enable --now looq-docker-names\.timer/);
});

test('postinst writes the Docker network snapshot before it restarts the agent', () => {
  const r = run('postinst', ['configure', '0.4.4'], { SYSTEMD: '1' });
  assert.equal(r.status, 0, r.stderr);
  const script = readFileSync(join(import.meta.dirname, 'deb', 'postinst'), 'utf8');
  const start = script.indexOf('systemctl start looq-docker-names.service || true');
  assert.ok(start > 0, 'the names unit is started synchronously and never fails the install');
  assert.ok(start < script.indexOf('systemctl restart looq-agent'), 'before the agent restarts');
  assert.match(r.log, /systemctl start looq-docker-names\.service/);
});

test('a failed snapshot does not fail the install', () => {
  const r = run('postinst', 'configure', { SYSTEMD: '1', FAIL_START: '1' });
  assert.equal(r.status, 0, r.stderr);
});

test('without systemd postinst touches no units', () => {
  const r = run('postinst', 'configure');
  assert.doesNotMatch(r.log, /systemctl/);
});

test('remove stops the names timer with the agent', () => {
  const r = run('prerm', 'remove', { SYSTEMD: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /systemctl disable --now looq-agent/);
  assert.match(r.log, /systemctl disable --now looq-docker-names\.timer/);
});

test('purge also erases the names directory', () => {
  assert.match(run('postrm', 'purge').log, /rm -rf \/etc\/looq \/var\/lib\/looq/);
});

test('looq-docker-names writes the names to a temporary file for the looq group and moves it into place', () => {
  const dir = mkdtempSync(join(tmpdir(), 'looq-names-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const fake = {
    docker: `echo "docker $*" >>"$LOG"
case "$1 $2" in
  'ps --no-trunc') printf 'abc web\\ndef db\\n';;
  'network ls') echo 'f741e9732f42';;
  'network inspect') printf 'f741e9732f42abcdef looq_default - looq default\\n123456789012abcdef other_default br-custom other default\\n234567890123abcdef shared - - -\\n345678901234abcdef bridge docker0 - -\\n';;
  *) exit 1;;
esac`,
    chgrp: 'echo "chgrp $*" >>"$LOG"',
  };
  for (const [name, body] of Object.entries(fake)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const log = join(dir, 'log');
  const out = join(dir, 'docker-names').replaceAll('\\', '/');
  const r = spawnSync('sh', [join(import.meta.dirname, 'deb', 'looq-docker-names')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH, LOG: log, LOOQ_DOCKER_NAMES: out },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8'), 'abc web\ndef db\n');
  assert.equal(existsSync(`${out}.tmp`), false);
  assert.equal(readFileSync(join(dir, 'docker-networks'), 'utf8'),
    'br-f741e9732f42 compose/looq/default\nbr-custom compose/other/default\nbr-234567890123 docker/shared\ndocker0 docker/bridge\n');
  const calls = readFileSync(log, 'utf8');
  assert.match(calls, /docker ps --no-trunc --format \{\{\.ID\}\} \{\{\.Names\}\}/);
  assert.ok(calls.includes(`chgrp looq ${out}.tmp`), calls);
  assert.match(calls, /docker network ls -q --filter driver=bridge/);
  assert.match(calls, /docker network inspect f741e9732f42 --format/);
  assert.ok(calls.includes(`chgrp looq ${out.replace('docker-names', 'docker-networks')}.tmp`), calls);
});

test('network API failure preserves the old snapshot; no bridge networks publishes an empty snapshot', () => {
  for (const fail of [true, false]) {
    const dir = mkdtempSync(join(tmpdir(), 'looq-networks-'));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    for (const [name, body] of Object.entries({
      docker: `case "$1 $2" in 'ps --no-trunc') echo 'abc web';; 'network ls') ${fail ? 'echo abc' : 'exit 0'};; 'network inspect') echo partial; exit 1;; *) exit 1;; esac`,
      chgrp: 'true',
    })) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    }
    const snapshot = join(dir, 'docker-networks');
    writeFileSync(snapshot, 'br-old compose/app/default\n');
    const r = spawnSync('sh', [join(import.meta.dirname, 'deb', 'looq-docker-names')], {
      encoding: 'utf8',
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, LOOQ_DOCKER_NAMES: join(dir, 'docker-names').replaceAll('\\', '/') },
    });
    assert.equal(r.status, fail ? 1 : 0, r.stderr);
    assert.equal(readFileSync(snapshot, 'utf8'), fail ? 'br-old compose/app/default\n' : '');
  }
});

test('a failing docker leaves the old names file as it was', () => {
  const dir = mkdtempSync(join(tmpdir(), 'looq-names-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const [name, body] of Object.entries({ docker: 'exit 1', chgrp: 'true' })) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const out = join(dir, 'docker-names').replaceAll('\\', '/');
  writeFileSync(out, 'old x\n');
  const r = spawnSync('sh', [join(import.meta.dirname, 'deb', 'looq-docker-names')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH, LOOQ_DOCKER_NAMES: out },
  });
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(out, 'utf8'), 'old x\n');
});

test('nfpm.yaml ships the plugins, the names script and both units, and the sources exist', () => {
  const yaml = readFileSync(join(import.meta.dirname, 'nfpm.yaml'), 'utf8');
  for (const [src, dst] of [
    ['dist/plugins/apt_updates', '/usr/share/looq/plugins-available/apt_updates'],
    ['dist/plugins/reboot_required', '/usr/share/looq/plugins-available/reboot_required'],
    ['dist/plugins/docker', '/usr/share/looq/plugins-available/docker'],
    ['dist/deb/looq-docker-names', '/usr/lib/looq/docker-names'],
    ['dist/deb/looq-docker-names.service', '/usr/lib/systemd/system/looq-docker-names.service'],
    ['dist/deb/looq-docker-names.timer', '/usr/lib/systemd/system/looq-docker-names.timer'],
  ]) {
    assert.ok(yaml.includes(`src: ${src}\n    dst: ${dst}\n`), `${src} -> ${dst}`);
    assert.ok(existsSync(join(import.meta.dirname, '..', src)), `${src} is missing`);
  }
});

test('the names unit is skipped without Docker and the timer fires every minute', () => {
  const unit = (f) => readFileSync(join(import.meta.dirname, 'deb', f), 'utf8');
  assert.match(unit('looq-docker-names.service'), /^ConditionPathExists=\/run\/docker\.sock$/m);
  assert.match(unit('looq-docker-names.service'), /^ExecStart=\/usr\/lib\/looq\/docker-names$/m);
  assert.match(unit('looq-docker-names.timer'), /^OnUnitActiveSec=60s$/m);
  // at boot the agent waits for the network snapshot, but does not depend on it
  assert.match(unit('looq-agent.service'), /^Wants=.*\blooq-docker-names\.service\b/m);
  assert.match(unit('looq-agent.service'), /^After=.*\blooq-docker-names\.service\b/m);
  assert.doesNotMatch(unit('looq-agent.service'), /^Requires=/m);
});
