// `node --test agent/dist/` : install.sh against stub commands (no root, no network, no apt).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'install.sh');
const HUB = 'https://looq.test';

// Every stub appends its command line to $LOG; the interesting ones are configured by env.
const stubs = {
  id: 'echo 0',
  dpkg: 'echo amd64',
  'dpkg-query': '[ -n "$HAVE" ] && printf %s "$HAVE" || exit 1',
  'apt-get': 'echo "apt-get $*" >>"$LOG"; echo "apt-env DEBIAN_FRONTEND=$DEBIAN_FRONTEND NEEDRESTART_MODE=$NEEDRESTART_MODE" >>"$LOG"',
  sha256sum: 'cat >/dev/null; [ "$BAD_SUM" != 1 ]',
  chgrp: 'true',
  systemctl: 'echo "systemctl $*" >>"$LOG"',
  curl: `
echo "curl $*" >>"$LOG"
out=; url=
while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift;; -*) ;; *) url=$1;; esac; shift; done
case $url in
  */agent/latest) echo "\${LATEST:-0.2.1}";;
  */SHA256SUMS) printf 'abc  looq-agent_0.2.1_amd64.deb\\n' >"$out";;
  *.deb) echo deb >"$out";;
  */api/v1/enroll) [ "$CODE_OK" = 1 ] && echo '{"token":"tok-123"}' || exit 22;;
  *) exit 22;;
esac`,
};

/** Runs install.sh; `token` and `agentEnv` pre-fill the config directory like an earlier install. */
function run(env = {}, { token, agentEnv } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-install-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const conf = join(dir, 'etc');
  mkdirSync(conf);
  if (token) writeFileSync(join(conf, 'token'), token);
  if (agentEnv) writeFileSync(join(conf, 'agent.env'), agentEnv);
  const log = join(dir, 'log');
  writeFileSync(log, '');
  const viaStdin = env.VIA_STDIN === '1';
  const r = spawnSync('sh', viaStdin ? [] : [script], {
    encoding: 'utf8',
    input: viaStdin ? readFileSync(script) : undefined,
    env: {
      ...process.env,
      PATH: bin + delimiter + process.env.PATH,
      LOOQ_CONF_DIR: conf,
      LOG: log,
      CODE_OK: '1',
      ...env,
    },
  });
  return {
    ...r,
    log: readFileSync(log, 'utf8'),
    read: (f) => readFileSync(join(conf, f), 'utf8'),
  };
}

test('a first install downloads the package, spends the code and starts the agent', () => {
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /apt-get install -y --allow-downgrades .*looq-agent_0\.2\.1_amd64\.deb/);
  assert.match(r.log, /systemctl restart looq-agent/);
  assert.equal(r.read('token'), 'tok-123\n');
  assert.equal(r.read('agent.env'), `LOOQ_HUB=${HUB}\n`);
});

test('apt-get runs in batch mode: no debconf questions, no needrestart dialog', () => {
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de', DEBIAN_FRONTEND: '', NEEDRESTART_MODE: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^apt-env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l$/m);
});

test('it works when piped into sh (curl | sh) and apt-get cannot eat the script', () => {
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de', VIA_STDIN: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /installed and running/);
});

test('without a token and a code it stops before installing anything', () => {
  const r = run({ LOOQ_HUB: HUB });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /LOOQ_CODE/);
  assert.equal(r.log, '');
});

test('an update reads the hub from agent.env, keeps the token and restarts', () => {
  const r = run({ HAVE: '0.2.0' }, { token: 'old\n', agentEnv: `LOOQ_HUB=${HUB}\n` });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /curl .*https:\/\/looq\.test\/agent\/latest/);
  assert.match(r.log, /apt-get install/);
  assert.match(r.log, /systemctl restart looq-agent/);
  assert.equal(r.read('token'), 'old\n');
});

test('the latest version already installed does nothing', () => {
  const r = run({ HAVE: '0.2.1' }, { token: 'old\n', agentEnv: `LOOQ_HUB=${HUB}\n` });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /up to date/);
  assert.doesNotMatch(r.log, /apt-get|systemctl/);
});

test('a code on an up-to-date install only swaps the token', () => {
  const r = run({ HAVE: '0.2.1', LOOQ_HUB: HUB, LOOQ_CODE: 'c0de' }, { token: 'old\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /apt-get/);
  assert.match(r.log, /systemctl restart looq-agent/);
  assert.equal(r.read('token'), 'tok-123\n');
});

test('a bad checksum stops the install', () => {
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de', BAD_SUM: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /checksum/);
  assert.doesNotMatch(r.log, /apt-get/);
});

test('a refused code is reported and writes no token', () => {
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de', CODE_OK: '0' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refused the code/);
  assert.throws(() => r.read('token'));
});

test('a code or version with odd characters is refused before any install', () => {
  assert.match(run({ LOOQ_HUB: HUB, LOOQ_CODE: 'a"b' }).stderr, /unexpected characters/);
  const r = run({ LOOQ_HUB: HUB, LOOQ_CODE: 'c0de', LATEST: '../../x' });
  assert.match(r.stderr, /bad version/);
  assert.doesNotMatch(r.log, /apt-get/);
});
