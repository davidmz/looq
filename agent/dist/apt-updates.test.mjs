import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'plugins', 'apt_updates');
const sources = `Package files:
 500 https://mirror.example/debian trixie-security/main amd64 Packages
     release o=Debian,a=stable-security,n=trixie-security,l=Debian-Security,c=main,b=amd64
 500 https://mirror.example/ubuntu noble-security/main amd64 Packages
     release o=Ubuntu,a=noble-security,n=noble,l=Ubuntu,c=main,b=amd64
 500 https://mirror.example/esm noble-apps-security/main amd64 Packages
     release o=UbuntuESMApps,a=noble-apps-security,n=noble,l=UbuntuESMApps,c=main,b=amd64
`;

function pkg(name, installed, candidate, securityVersion = '', source = 'debian trixie-security') {
  return `${name}:
  Installed: ${installed}
  Candidate: ${candidate}
  Version table:
     ${candidate} 500
        500 https://normal.example/repo stable/main amd64 Packages
${[].concat(securityVersion).filter(Boolean).map(version => `     ${version} 500
        500 https://mirror.example/${source}/main amd64 Packages
`).join('')} *** ${installed} 100
        100 /var/lib/dpkg/status
`;
}

function run(packages = '', options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-apt-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(dir, 'sources'), sources);
  writeFileSync(join(dir, 'packages'), packages);
  for (const [name, body] of Object.entries({
    'apt-cache': `if [ "$*" = policy ]; then cat "$FIXTURE/sources"; else cat "$FIXTURE/packages"; fi\nexit ${options.fail ? 1 : 0}`,
    // These fixtures use increasing final digits. Debian ordering itself belongs to dpkg.
    dpkg: '[ "$1" = --compare-versions ] && [ "$3" = gt ] || exit 2\n[ "$2" \\> "$4" ]',
    'unattended-upgrade': 'exit 1',
    'apt-config': `cat <<'EOF'\n${options.config ?? 'APT::Periodic::Unattended-Upgrade "1";'}\nEOF`,
    systemctl: `[ "$*" = "is-active --quiet apt-daily-upgrade.timer" ] && exit ${options.active ? 0 : 1}\nexit 1`,
    date: `echo ${options.now ?? 1_800_000_000}`,
  })) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return spawnSync('sh', [script], {
    encoding: 'utf8',
    env: {
      ...process.env, PATH: bin + delimiter + process.env.PATH, FIXTURE: dir.replaceAll('\\', '/'),
      LOOQ_APT_UPDATES_STATE_DIR: (options.stateDir ?? dir).replaceAll('\\', '/'),
    },
  });
}

test('emits versions, change types and security updates first, including an intermediate security version', () => {
  const r = run(pkg('revision', '2.4.2-3', '2.4.2-4') +
    pkg('minor', '5:29.9.3-1', '5:29.10.0-1') +
    pkg('patch:amd64', '2.6.1', '2.6.3', '2.6.2'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cols Package\tCurrent\tAvailable\tSecurity\tChange\tSTATUS\nrow patch:amd64\t2.6.1\t2.6.3\tSecurity\tPatch\tWARN\n/);
  assert.match(r.stdout, /row revision\t2.4.2-3\t2.4.2-4\t\tRevision\tOK/);
  assert.match(r.stdout, /row minor\t5:29.9.3-1\t5:29.10.0-1\t\tMinor\tOK/);
});

test('reports in the software category', () => {
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^report package_updates\ntitle Package Updates\ncategory software\ninterval 3600\n/);
});

test('recognizes Ubuntu and ESM security sources on mirrors', () => {
  for (const source of ['ubuntu noble-security', 'esm noble-apps-security']) {
    const r = run(pkg('lib', '1.0.1', '1.0.2', '1.0.2', source));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\tSecurity\tPatch\tWARN/);
  }
});

test('waits 48 hours per package and security version across runs', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'looq-apt-state-'));
  const stateFile = join(stateDir, 'pending');
  const start = 1_800_000_000;
  const limit = start + 48 * 3600;
  const options = { active: true, stateDir };
  const first = pkg('lib:amd64', '1.0.1', '1.0.4', ['1.0.3', '1.0.2']);
  const pending = /\tSecurity \(auto-update pending\)\tPatch\tOK/;

  assert.match(run(first, options).stdout, pending);
  assert.equal(readFileSync(stateFile, 'utf8'), `lib:amd64\t1.0.3\t${start}\n`);
  assert.match(run(first, { ...options, now: limit - 1 }).stdout, pending);
  assert.match(run(pkg('lib:amd64', '1.0.1', '1.0.5', '1.0.3'), { ...options, now: limit }).stdout, /\tSecurity\tPatch\tWARN/);
  assert.notEqual(run('', { ...options, fail: true }).status, 0);
  assert.equal(readFileSync(stateFile, 'utf8'), `lib:amd64\t1.0.3\t${start}\n`);

  const next = pkg('lib:amd64', '1.0.1', '1.0.5', '1.0.4');
  assert.match(run(next, { ...options, now: limit }).stdout, pending);
  assert.equal(readFileSync(stateFile, 'utf8'), `lib:amd64\t1.0.4\t${limit}\n`);
  assert.match(run(pkg('lib:amd64', '1.0.4', '1.0.5', '1.0.4'), { ...options, now: limit + 1 }).stdout, /\t\tPatch\tOK/);
  assert.equal(readFileSync(stateFile, 'utf8'), '');
});

test('warns immediately when APT automation is disabled or state cannot be saved', () => {
  const pkgWithFix = pkg('lib', '1.0.1', '1.0.2', '1.0.2');
  const warning = /\tSecurity\tPatch\tWARN/;
  assert.match(run(pkgWithFix, { active: false }).stdout, warning);
  assert.match(run(pkgWithFix, { active: true, config: 'APT::Periodic::Unattended-Upgrade "0";' }).stdout, warning);
  assert.match(run(pkgWithFix, {
    active: true, config: 'APT::Periodic::Enable "0";\nAPT::Periodic::Unattended-Upgrade "1";',
  }).stdout, warning);
  const dir = mkdtempSync(join(tmpdir(), 'looq-apt-no-state-'));
  assert.match(run(pkgWithFix, { active: true, stateDir: join(dir, 'missing') }).stdout, warning);
});

test('ignores security versions already installed or above the candidate', () => {
  for (const version of ['1.0.1', '1.0.3']) {
    assert.match(run(pkg('lib', '1.0.1', '1.0.2', version)).stdout, /\t\tPatch\tOK/);
  }
});

test('handles major, epoch and nonnumeric upstream changes', () => {
  const r = run(pkg('major', '1.2.3', '2.0.0') + pkg('epoch', '1:1.2.3', '2:1.2.3') + pkg('other', '2025a', '2025b'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\tMajor\tOK/);
  assert.equal((r.stdout.match(/\tOther\tOK/g) || []).length, 2);
});

test('empty success clears the snapshot and failures emit no snapshot', () => {
  assert.equal(run().status, 0);
  assert.doesNotMatch(run().stdout, /^row /m);
  const r = run('', { fail: true });
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  const malformed = run(pkg('bad', '(none)', '1.2.3'));
  assert.notEqual(malformed.status, 0);
  assert.equal(malformed.stdout, '');
});

test('silently exits on systems without apt-cache', () => {
  const body = readFileSync(script, 'utf8');
  const r = spawnSync('sh', ['-c', 'PATH=/nonexistent\n' + body], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
});
