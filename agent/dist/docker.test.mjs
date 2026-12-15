// `node --test agent/dist/` : the docker plugin against a fake cgroup v2 tree and a names file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'plugins', 'docker');

/** Adds one container's cgroup directory; `dir` is relative to the cgroup root. */
function container(root, dir, { usec, current, inactive = 0, max = 'max' }) {
  const d = join(root, dir);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'cpu.stat'), `usage_usec ${usec}\nuser_usec 1\nsystem_usec 1\n`);
  writeFileSync(join(d, 'memory.current'), `${current}\n`);
  writeFileSync(join(d, 'memory.stat'), `anon 1\ninactive_file ${inactive}\nactive_file 5\n`);
  writeFileSync(join(d, 'memory.max'), `${max}\n`);
}

/** A cgroup root and a names file; `names` null leaves the file out. */
function fixture(names, { v2 = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-docker-'));
  const root = join(dir, 'cgroup');
  mkdirSync(root);
  if (v2) writeFileSync(join(root, 'cgroup.controllers'), 'cpu memory io\n');
  const file = join(dir, 'docker-names');
  if (names !== null) writeFileSync(file, names);
  const stat = join(dir, 'stat');
  writeFileSync(stat, 'cpu  9 9 9 9\ncpu0 1 1 1 1\ncpu1 1 1 1 1\ncpu2 1 1 1 1\ncpu3 1 1 1 1\nintr 5\n');
  return { root, file, stat };
}

function run({ root, file, stat }) {
  // forward slashes: the plugin globs the path, and a backslash would escape (Windows with Git's sh)
  const fwd = (p) => p.replaceAll('\\', '/');
  return spawnSync('sh', [fwd(script)], {
    encoding: 'utf8',
    env: { ...process.env, LOOQ_DOCKER_CGROUP: fwd(root), LOOQ_DOCKER_NAMES: fwd(file), LOOQ_PROC_STAT: fwd(stat) },
  });
}

test('prints CPU as a percent of the whole machine (4 cores) and memory without the droppable page cache', () => {
  const fx = fixture('aaa1 web\nbbb2 db\nccc3 cache\nzzz9 stopped\n');
  container(fx.root, 'system.slice/docker-aaa1.scope', { usec: 2500000, current: 104857600, inactive: 4857600, max: 536870912 });
  container(fx.root, 'system.slice/docker-bbb2.scope', { usec: 10000, current: 2048 });
  container(fx.root, 'docker/ccc3', { usec: 0, current: 100, inactive: 300 }); // cgroupfs driver
  container(fx.root, 'system.slice/docker-ddd4.scope', { usec: 1, current: 1 }); // not in the names file
  const r = run(fx);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    `graph docker_cpu
title Docker CPU
vlabel %
category system
stack yes
web.label web
web.type COUNTER
web.value 62.5000
db.label db
db.type COUNTER
db.value 0.2500
cache.label cache
cache.type COUNTER
cache.value 0.0000

graph docker_memory
title Docker memory
vlabel bytes
base 1024
category system
stack yes
web.label web
web.value 100000000
web.max 536870912
db.label db
db.value 2048
cache.label cache
cache.value 0
`,
  );
  assert.equal(r.stderr, '');
});

test('names that sanitise to one id: the second is shown under its container id', () => {
  const fx = fixture('aaa1 My_App.1\nbbb2 my-app-1\n');
  container(fx.root, 'system.slice/docker-aaa1.scope', { usec: 1, current: 1 });
  container(fx.root, 'system.slice/docker-bbb2.scope', { usec: 1, current: 1 });
  const r = run(fx);
  assert.match(r.stdout, /^my_app_1\.label My_App\.1$/m);
  assert.match(r.stdout, /^cbbb2\.label my-app-1$/m);
});

test('a missing counter is U, not zero', () => {
  const fx = fixture('aaa1 web\n');
  container(fx.root, 'system.slice/docker-aaa1.scope', { usec: 1, current: 1 });
  writeFileSync(join(fx.root, 'system.slice/docker-aaa1.scope/memory.current'), 'oops\n');
  const r = run(fx);
  assert.match(r.stdout, /^web\.value U$/m);
});

for (const [what, fx] of [
  ['no cgroup v2', fixture('aaa1 web\n', { v2: false })],
  ['no names file', fixture(null)],
  ['no containers', fixture('aaa1 web\n')],
]) {
  test(`prints nothing and succeeds with ${what}`, () => {
    container(fx.root, 'system.slice/docker-aaa1.scope', { usec: 1, current: 1 });
    if (what === 'no containers') writeFileSync(fx.file, 'zzz9 gone\n');
    const r = run(fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
  });
}

test('warns on stderr when the names file is stale, still prints', () => {
  const fx = fixture('aaa1 web\n');
  container(fx.root, 'system.slice/docker-aaa1.scope', { usec: 1, current: 1 });
  const old = new Date(Date.now() - 3600_000);
  utimesSync(fx.file, old, old);
  const r = run(fx);
  assert.match(r.stderr, /older than 10 minutes/);
  assert.match(r.stdout, /^graph docker_cpu$/m);
});

test('a container with legacy links is shown under its first name', () => {
  const fx = fixture('aaa1 web,app/web\n');
  container(fx.root, 'system.slice/docker-aaa1.scope', { usec: 1, current: 1 });
  assert.match(run(fx).stdout, /^web\.label web$/m);
});

test('CPU is U when the cores cannot be counted, not a share of one core', () => {
  const fx = fixture('aaa1 web\n');
  container(fx.root, 'system.slice/docker-aaa1.scope', { usec: 2500000, current: 1 });
  writeFileSync(fx.stat, 'intr 5\n');
  assert.match(run(fx).stdout, /^web\.value U$/m);
});

test('a machine with 2 cores: one busy core is 50%', () => {
  const fx = fixture('aaa1 web\n');
  container(fx.root, 'system.slice/docker-aaa1.scope', { usec: 1000000, current: 1 });
  writeFileSync(fx.stat, 'cpu 1\ncpu0 1\ncpu1 1\n');
  assert.match(run(fx).stdout, /^web\.value 50\.0000$/m);
});
