// `node --test agent/dist/` : the shell agent (looq-agent.sh) against fake systems. Its commands
// are replaced by scripts first on PATH; the Linux /proc and /sys come from the Go agent's
// fixtures, so the output is checked against the Go agent's own golden file. The FreeBSD
// outputs are from real 11.4 and 12.3 machines, with documentation addresses.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'looq-agent.sh');
const builtin = join(import.meta.dirname, '..', 'internal', 'builtin', 'testdata');
// forward slashes: the script globs paths, and a backslash would escape (Windows with Git's sh)
const fwd = (p) => p.replaceAll('\\', '/');

/** A temp dir with bin/ holding fake commands: name -> output, or a script body starting with "#!". */
function fakes(commands) {
  const dir = mkdtempSync(join(tmpdir(), 'looq-sh-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const [name, out] of Object.entries(commands)) {
    let body = out;
    if (!out.startsWith('#!')) {
      writeFileSync(join(bin, `${name}.out`), out);
      body = `#!/bin/sh\ncat "$(dirname "$0")/${name}.out"\n`;
    }
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  return dir;
}

function uname(s, r, m, n) {
  return `#!/bin/sh\ncase $1 in -s) echo ${s};; -r) echo ${r};; -m) echo ${m};; -n) echo ${n};; esac\n`;
}

function run(dir, args, env = {}) {
  return spawnSync('sh', [fwd(script), ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: join(dir, 'bin') + delimiter + process.env.PATH, ...env },
  });
}

/** graph id -> { key: value } with field attributes as "<field>.<attr>" keys. */
function graphs(out) {
  const g = {};
  let cur;
  for (const line of out.split('\n')) {
    const [k, ...rest] = line.split(' ');
    if (k === 'graph') g[rest[0]] = cur = {};
    else if (cur && k && !k.startsWith('@')) cur[k] = rest.join(' ');
  }
  return g;
}

const md5 = (s) => createHash('md5').update(s).digest('hex').slice(0, 12);

test('Linux: Docker network graphs survive bridge recreation and distinguish Compose projects', () => {
  const { dir, env } = linuxFixture();
  const state = join(env.LOOQ_ROOT, 'var/lib/looq');
  mkdirSync(state, { recursive: true });
  for (const bridge of ['br-old', 'br-new']) {
    writeFileSync(join(env.LOOQ_ROOT, 'proc/net/dev'),
      `${bridge}: 100 0 2 3 0 0 0 0 200 0 4 5 0 0 0 0\nbr-other: 300 0 0 0 0 0 0 0 400 0 0 0 0 0 0 0\n`);
    writeFileSync(join(state, 'docker-networks'), `${bridge} compose/app/default\nbr-other compose/other/default\nmalformed\n`);
    const r = run(dir, ['--print'], env);
    assert.equal(r.status, 0, r.stderr);
    const g = graphs(r.stdout);
    const id = `docker_${md5('compose/app/default')}`;
    assert.equal(g[`net_${id}`].title, 'Network compose/app/default');
    assert.equal(g[`net_${id}`]['in.value'], '800');
    assert.equal(g[`neterr_${id}`]['out_errors.value'], '4');
    assert.equal(g[`net_docker_${md5('compose/other/default')}`]['in.value'], '2400');
    assert.equal(g.net_br_old, undefined);
    assert.equal(g.net_br_new, undefined);
  }
});

test('Linux: a Docker bridge the snapshot does not know yet waits for it', () => {
  const { dir, env } = linuxFixture();
  const line = (n) => `${n}: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n`;
  writeFileSync(join(env.LOOQ_ROOT, 'proc/net/dev'), ['br-6991a222bdb7', 'docker0', 'br-custom', 'eth0'].map(line).join(''));
  const titles = () => {
    const r = run(dir, ['--print'], env);
    assert.equal(r.status, 0, r.stderr);
    return Object.entries(graphs(r.stdout)).filter(([id]) => id.startsWith('net_')).map(([, g]) => g.title).sort();
  };
  // no snapshot at all (no Docker names timer): raw names, as before
  assert.deepEqual(titles(), ['Network br-6991a222bdb7', 'Network br-custom', 'Network docker0', 'Network eth0']);
  const state = join(env.LOOQ_ROOT, 'var/lib/looq');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'docker-networks'), '');
  assert.deepEqual(titles(), ['Network br-custom', 'Network eth0']);
  writeFileSync(join(state, 'docker-networks'), 'br-6991a222bdb7 compose/umami/default\ndocker0 docker/bridge\n');
  assert.deepEqual(titles(), ['Network br-custom', 'Network compose/umami/default', 'Network docker/bridge', 'Network eth0']);
});

/** The Go agent's Linux fixture tree; by-id links are files holding the target (a fake readlink reads them). */
function linuxFixture() {
  const dir = fakes({
    uname: uname('Linux', '6.1.0-18-amd64', 'x86_64', 'web1'),
    readlink: '#!/bin/sh\ncat "$1"\n',
    getconf: '4096\n',
    zpool: 'tank\t1000\t413\t587\nRoot\t10\t1\t9\n',
    stat: `#!/bin/sh
for m; do :; done
case $m in /) echo "1000 400 350 4096";; /var/log) echo "100 66 66 1024";; "/media/my disk") echo "10 10 10 512";; *) exit 1;; esac
`,
  });
  const root = join(dir, 'root');
  cpSync(join(builtin, 'linux'), root, { recursive: true });
  for (const dev of ['dm-0', 'loop0', 'nvme0n1', 'sda', 'sr0', 'vda']) mkdirSync(join(root, 'sys', 'block', dev), { recursive: true });
  const byID = join(root, 'dev', 'disk', 'by-id');
  mkdirSync(byID, { recursive: true });
  for (const [link, target] of Object.entries({
    'ata-Samsung_SSD_870_EVO_1TB_S6PTNX0R123456': 'sda',
    'wwn-0x5002538e40a1b2c3': 'sda',
    'scsi-SATA_Samsung_SSD_870_S6PTNX0R123456': 'sda',
    'ata-Samsung_SSD_870_EVO_1TB_S6PTNX0R123456-part1': 'sda1',
    'dm-name-vg-root': 'dm-0',
  })) writeFileSync(join(byID, link), `../../${target}\n`);
  return { dir, env: { LOOQ_ROOT: fwd(root), LOOQ_PLUGINS: fwd(join(dir, 'none')) } };
}

test('Linux: the same output as the Go agent on its fixtures', () => {
  const { dir, env } = linuxFixture();
  const r = run(dir, ['--print'], env);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n');
  assert.deepEqual(lines.slice(0, 5), [
    '@version 0.2.0-sh',
    '@os linux',
    '@os_version Debian GNU/Linux 12 (bookworm), kernel 6.1.0-18-amd64',
    '@arch amd64',
    '@hostname web1',
  ]);
  assert.match(lines[5], /^@ts \d+$/);
  const golden = readFileSync(join(builtin, 'linux.golden'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(lines.slice(6).join('\n'), golden.split('\n').slice(1).join('\n'));
});

const bravoNetstat = `Name    Mtu Network                  Address                                    Ipkts Ierrs Idrop     Ibytes    Opkts Oerrs     Obytes  Coll  Drop
igb0   1500 <Link#1>                 00:00:5e:00:53:01                       1963638040     0     0 2187700345704 944346978     0 838480197252     0     0
igb0      - 198.51.100.172/30        198.51.100.174                          1115088919     -     - 2115881295087 1371854774     - 825259028876     -     -
igb1   1500 <Link#2>                 00:00:5e:00:53:02                       42470091638     0     0 5341916554884 40270605478     0 12195313974701     0     0
igb1      - 192.168.0.0/24           192.168.0.5                             40938375903     -     - 4653093172962 43854308464     - 11631524894497     -     -
lo0   16384 <Link#3>                 lo0                                     1740055899     0     0 3993877871882 1740055899     0 3993877871882     0     0
lo0       - 127.0.0.0/8              127.0.0.1                                7666856     -     -  953546155 601654354     - 3181966931817     -     -
igb2*  1500 <Link#5>                                                                 0     0     0          0        0     0          0     0     0
`;

/** FreeBSD 12.3 with ZFS ("bravo"); the sysctl values not taken from it are made up. */
function bravo() {
  const boot = Math.floor(Date.now() / 1000) - 1082592; // 12.53 days
  return fakes({
    uname: uname('FreeBSD', '12.3-RELEASE', 'amd64', 'bravo'),
    md5: '#!/bin/sh\nmd5sum\n',
    sysctl: `kern.smp.cpus: 8
kern.clockrate: { hz = 1000, tick = 1000, profhz = 8128, stathz = 127 }
kern.cp_time: 12700 254 2540 508 127000
vm.loadavg: { 0.42 0.35 0.30 }
kern.boottime: { sec = ${boot}, usec = 0 } Sat Nov  1 10:20:30 2026
hw.pagesize: 4096
vm.stats.vm.v_page_count: 24513806
vm.stats.vm.v_free_count: 3939600
vm.stats.vm.v_inactive_count: 6074230
vm.stats.vm.v_active_count: 1000000
vm.stats.vm.v_laundry_count: 25600
vm.stats.vm.v_wire_count: 10000000
vm.stats.vm.v_swappgsin: 12800
vm.stats.vm.v_swappgsout: 25600
kstat.zfs.misc.arcstats.size: 34456710192
kstat.zfs.misc.arcstats.c_min: 4294967296
`,
    swapinfo: `Device          1K-blocks     Used    Avail Capacity
/dev/da0p2        8388608   692392  7696216     8%
/dev/da1p2        8388608   692424  7696184     8%
Total            16777216  1384816 15392400     8%
`,
    iostat: `                        extended device statistics
device           r/i         w/i         kr/i         kw/i qlen   tsvc_t/i      sb/i
da0       14181984.0 271178845.0  766200639.5 5862108816.0    0   392834.9  297073.2
da1       14507679.0 273258779.0  759712791.5 5862107464.0    0   382635.4  292187.8
da2      1810408402.0 1004244482.0 230671491607.0 45592363483.5    1  9856044.0 1955056.0
pass0       542814.0         0.0     235360.2          0.0    0     2199.6    2199.6
cd0              1.0         0.0          1.0          0.0    0        0.0       0.0
`,
    geom: `Geom name: da2
Providers:
1. Name: da2
   Mediasize: 1000204886016 (932G)
   descr: Samsung SSD 860
   ident: S3Z1NB0K123456
   fwheads: 255

Geom name: da0
Providers:
1. Name: da0
   ident: (null)
`,
    netstat: bravoNetstat,
    df: `Filesystem         1024-blocks      Used     Avail Capacity  Mounted on
zroot/ROOT/default   902774768   1254432 901520336     0%    /
devfs                        1         1         0   100%    /dev
/dev/da4p1            10000000   5000000   4200000    54%    /data store
/dev/da5p1                1000       960       -40   104%    /full
`,
    mount: `zroot/ROOT/default	/	zfs	rw	0	0
devfs	/dev	devfs	rw	0	0
/dev/da4p1	/data\\040store	ufs	rw	2	2
/dev/da5p1	/full	ufs	rw	2	2
`,
    zpool: 'ssd\t511101108224\t377078760448\t134022347776\nzroot\t987842478080\t63403958272\t924438519808\n',
  });
}

test('FreeBSD 12.3 with ZFS: counters from the base tools, pools instead of datasets', () => {
  const r = run(bravo(), ['--print', '--plugins', '/nonexistent']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^@version 0\.2\.0-sh\n@os freebsd\n@os_version 12\.3-RELEASE\n@arch amd64\n@hostname bravo\n@ts \d+\n@plugin cpu\n/);
  assert.deepEqual(
    [...r.stdout.matchAll(/^@plugin (\w+)$/gm)].map((m) => m[1]),
    ['cpu', 'load', 'memory', 'swap', 'uptime', 'df', 'diskio', 'net', 'neterr'],
  );
  const g = graphs(r.stdout);
  // ticks × 100 / (stathz × CPUs): the rates add up to the machine's 100 %
  assert.deepEqual(
    ['system', 'user', 'nice', 'irq', 'idle'].map((f) => g.cpu[`${f}.value`]),
    ['250', '1250', '25', '50', '12500'],
  );
  assert.equal(g.cpu.share, 'yes');
  assert.deepEqual([g.load['load1.value'], g.load['load15.value']], ['0.42', '0.3']);
  // available = free + inactive + ARC above c_min (BUILTIN_METRICS §2.3)
  assert.deepEqual([g.memory['used.value'], g.memory['available.value']], ['29230158800', '71178390576']);
  assert.equal(g.memory_detail['wired.value'], String(10000000 * 4096 - 34456710192));
  assert.equal(g.memory_detail['arc.value'], '34456710192');
  assert.deepEqual([g.swap['used.value'], g.swap['free.value']], ['1418051584', '15761817600']);
  assert.equal(g.swap_io['out.value'], String(25600 * 4096));
  assert.equal(g.uptime['uptime.value'], '12.53');
  // ZFS datasets and devfs out, the pools in; avail below zero past the root reserve counts as 0
  assert.deepEqual(Object.keys(g).filter((k) => k.startsWith('df_')), ['df_data_store', 'df_full', 'df_ssd', 'df_zroot']);
  assert.equal(g.df['data_store.label'], '/data store');
  assert.equal(g.df['data_store.value'], '54.3');
  assert.deepEqual([g.df_full['used.value'], g.df_full['reserved.value'], g.df_full['free.value']], ['983040', '40960', '0']);
  assert.equal(g.df['full.value'], '100');
  assert.equal(g.df['ssd.label'], 'ssd (zpool)');
  assert.deepEqual([g.df['ssd.value'], g.df['zroot.value']], ['73.8', '6.4']);
  assert.equal(g.df_zroot.title, 'ZFS pool zroot');
  assert.equal(g.df['zroot.critical'], '>95');
  // a disk with a GEOM ident goes by its md5, the others by name; pass and cd are not disks
  const id = md5('S3Z1NB0K123456');
  assert.deepEqual(Object.keys(g).filter((k) => k.startsWith('diskio_')), ['diskio_da0', 'diskio_da1', `diskio_${id}`]);
  assert.equal(g[`diskio_${id}`].title, 'Disk I/O da2 (S3Z1NB0K123456)');
  assert.equal(g[`diskio_${id}`]['read.value'], String(230671491607 * 1024));
  assert.equal(g.diskbusy[`${id}.value`], '195505600');
  assert.equal(g.diskbusy[`${id}.label`], 'da2');
  // the link rows only, without loopback; the down interface without its "*"
  assert.deepEqual(Object.keys(g).filter((k) => k.startsWith('net_')), ['net_igb0', 'net_igb1', 'net_igb2']);
  assert.equal(g.net_igb1['in.value'], String(5341916554884 * 8));
  assert.equal(g.net_igb1['out.value'], String(12195313974701 * 8));
  assert.equal(g.neterr_igb0.interval, '60');
});

test('FreeBSD 11.4 without ZFS: missing sysctls are skipped, swap on md0 counts', () => {
  const dir = fakes({
    uname: uname('FreeBSD', '11.4-RELEASE-p9', 'amd64', 'alpha'),
    md5: '#!/bin/sh\nmd5sum\n',
    // sysctl -i leaves out the OIDs it does not know (no ARC without ZFS)
    sysctl: `kern.smp.cpus: 2
kern.clockrate: { hz = 1000, tick = 1000, profhz = 8128, stathz = 0 }
kern.cp_time: 1000 0 1000 0 18000
vm.loadavg: { 1.00 0.50 0.25 }
hw.pagesize: 4096
vm.stats.vm.v_page_count: 4072502
vm.stats.vm.v_free_count: 181700
vm.stats.vm.v_inactive_count: 2719806
vm.stats.vm.v_wire_count: 100
`,
    swapinfo: `Device          1K-blocks     Used    Avail Capacity
/dev/da0p3        4194304   122384  4071920     3%
/dev/md0         12582912   127732 12455180     1%
Total            16777216   250116 16527100     1%
`,
    iostat: `                        extended device statistics
device           r/i         w/i         kr/i         kw/i qlen   tsvc_t/i      sb/i
md0          34198.0     17719.0          0.0          0.0    0      911.7     552.1
da0       66871175.0  90208357.0 1615104547.5 5127308707.0    0  3058828.6  326217.4
pass0            0.0         0.0          0.0          0.0    0        0.0       0.0
`,
    geom: '#!/bin/sh\nexit 1\n',
    netstat: bravoNetstat,
    df: 'Filesystem 1024-blocks Used Avail Capacity Mounted on\n/dev/da0p2 1000 600 300 67% /\n',
    mount: '/dev/da0p2\t/\tufs\trw\t1\t1\n',
  });
  const r = run(dir, ['--print', '--plugins', '/nonexistent']);
  assert.equal(r.status, 0, r.stderr);
  const g = graphs(r.stdout);
  // stathz 0 falls back to hz
  assert.equal(g.cpu['idle.value'], '900');
  assert.deepEqual([g.memory['used.value'], g.memory['available.value']], ['4796399616', '11884568576']);
  assert.equal(g.memory_detail['arc.value'], undefined);
  assert.equal(g.memory_detail['wired.value'], '409600');
  assert.deepEqual([g.swap['used.value'], g.swap['free.value']], [String(250116 * 1024), String(16527100 * 1024)]);
  assert.equal(g.swap_io, undefined);
  assert.equal(g.uptime, undefined);
  assert.deepEqual(Object.keys(g).filter((k) => k.startsWith('diskio_')), ['diskio_da0', 'diskio_md0']);
  assert.equal(g.diskbusy['md0.value'], '55210');
  assert.equal(g.df_root['reserved.value'], String(100 * 1024));
});

test('plugins: @ lines are cut, a failed plugin is left out and --print exits non-zero', () => {
  const { dir, env } = linuxFixture();
  const plugins = join(dir, 'plugins');
  mkdirSync(plugins);
  writeFileSync(join(plugins, 'temp.sh'), '#!/bin/sh\necho "@ts 1"\necho "temp.value 42"\n');
  writeFileSync(join(plugins, 'broken'), '#!/bin/sh\necho "x.value 1"\nexit 3\n');
  writeFileSync(join(plugins, 'notes.txt'), 'not executable\n');
  for (const f of ['temp.sh', 'broken']) chmodSync(join(plugins, f), 0o755);
  chmodSync(join(plugins, 'notes.txt'), 0o644);
  const r = run(dir, ['--print'], { ...env, LOOQ_PLUGINS: fwd(plugins) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /plugin broken failed \(exit 3\)/);
  assert.match(r.stdout, /\n@ts \d+\n@plugin temp\ntemp\.value 42\n$/);
  assert.doesNotMatch(r.stdout, /@ts 1\n|x\.value/);
});

test('--no-builtin: only plugins, a bare @ts when there are none', () => {
  const { dir, env } = linuxFixture();
  const plugins = join(dir, 'plugins');
  mkdirSync(plugins);
  let r = run(dir, ['--print', '--no-builtin'], { ...env, LOOQ_PLUGINS: fwd(plugins) });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /\n@ts \d+\n$/);
  writeFileSync(join(plugins, 'sales'), '#!/bin/sh\necho "avg.value 12"\n');
  chmodSync(join(plugins, 'sales'), 0o755);
  r = run(dir, ['--print', '--no-builtin'], { ...env, LOOQ_PLUGINS: fwd(plugins) });
  assert.match(r.stdout, /\n@ts \d+\n@ts \d+\n@plugin sales\navg\.value 12\n$/);
  assert.doesNotMatch(r.stdout, /@plugin (cpu|memory)/);
});

test('sending: the token goes through a curl config file, never the command line', async () => {
  const { dir, env } = linuxFixture();
  const seen = join(dir, 'seen');
  mkdirSync(seen);
  // records its arguments, the config and the body, then stops the agent (its parent)
  writeFileSync(join(dir, 'bin', 'curl'), `#!/bin/sh
printf '%s\\n' "$@" > "${fwd(seen)}/args"
while [ $# -gt 0 ]; do [ "$1" = -K ] && cp "$2" "${fwd(seen)}/config"; shift; done
cat > "${fwd(seen)}/body"
kill $PPID
`);
  chmodSync(join(dir, 'bin', 'curl'), 0o755);
  writeFileSync(join(dir, 'token'), 'secret-token\n');
  const child = spawn('sh', [fwd(script), '--hub', 'https://hub.example/', '--token-file', fwd(join(dir, 'token'))], {
    env: { ...process.env, PATH: join(dir, 'bin') + delimiter + process.env.PATH, ...env },
  });
  const timer = setTimeout(() => child.kill(), 20000);
  await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(timer);
  const args = readFileSync(join(seen, 'args'), 'utf8');
  assert.doesNotMatch(args, /secret-token/);
  assert.match(args, /https:\/\/hub\.example\/api\/v1\/metrics\n/);
  assert.equal(readFileSync(join(seen, 'config'), 'utf8'), 'header = "Authorization: Bearer secret-token"\n');
  const body = readFileSync(join(seen, 'body'), 'utf8');
  assert.match(body, /^@version 0\.2\.0-sh\n/);
  assert.match(body, /\n@plugin df\n/); // the first tick has the slow groups
});
