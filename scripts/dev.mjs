// A local environment to look at the product: Hub, web client and two agents (this machine and WSL).
// State lives in .dev/ (not in git): database, key, host tokens, the admin password, logs.
// `node scripts/dev.mjs` (or `just dev`) starts it; Ctrl+C stops everything.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEV = join(ROOT, '.dev');
const win = process.platform === 'win32';
const HUB = process.env.LOOQ_DEV_HUB ?? 'http://127.0.0.1:3000';
const children = [];
mkdirSync(join(DEV, 'data'), { recursive: true });

const envFile = join(DEV, 'hub.env');
if (!existsSync(envFile)) {
  writeFileSync(
    envFile,
    [
      'LOOQ_PUBLIC_URL=http://localhost:5173',
      `LOOQ_SECRET_KEY=${randomBytes(32).toString('base64')}`,
      `LOOQ_DATA_DIR=${join(DEV, 'data')}`,
      'LOOQ_HOST=0.0.0.0', // WSL reaches the Hub through the Windows address
    ].join('\n') + '\n',
  );
}
const hubEnv = Object.fromEntries(
  readFileSync(envFile, 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)),
);

const node = ['--disable-warning=ExperimentalWarning'];
const cli = (...args) =>
  execFileSync('node', [...node, join(ROOT, 'server/src/cli.ts'), ...args], {
    env: { ...process.env, ...hubEnv },
    encoding: 'utf8',
  });

/** Starts a long-running process with its output in .dev/<name>.log. */
function run(name, cmd, args, opts = {}) {
  const log = openSync(join(DEV, `${name}.log`), 'w');
  // pnpm is a .cmd file on Windows and needs a shell; a command line, not an args list, avoids
  // Node's warning about unescaped arguments.
  const viaShell = win && opts.shell;
  const child = viaShell
    ? spawn([cmd, ...args].join(' '), { stdio: ['ignore', log, log], ...opts })
    : spawn(cmd, args, { stdio: ['ignore', log, log], ...opts });
  child.on('exit', (code) => console.log(`${name} exited (${code}), see .dev/${name}.log`));
  children.push(child);
  return child;
}

function stop() {
  for (const c of children) {
    if (c.exitCode !== null || !c.pid) continue;
    if (win) spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F']);
    else c.kill();
  }
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

async function up(url) {
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`${url} did not come up`);
}

// A second environment would start a second agent under the same token, and the Hub would take
// their interleaved counters for resets and jumps. If something already answers, leave it alone.
if (await fetch(HUB).then(() => true, () => false)) {
  console.error(`${HUB} already answers: the dev environment is running, not starting another.`);
  process.exit(1);
}

run('hub', 'node', [...node, join(ROOT, 'server/src/main.ts')], {
  cwd: join(ROOT, 'server'),
  env: { ...process.env, ...hubEnv },
});
await up(`${HUB}/api/v1/hosts`);

// The first start: an administrator, a group, and one host per agent with its token.
const adminFile = join(DEV, 'admin.txt');
if (!existsSync(adminFile)) {
  const req = async (method, path, body, headers = {}) => {
    const res = await fetch(`${HUB}/api/v1${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-requested-with': 'looq', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res;
  };
  const email = 'admin@looq.test';
  const password = randomBytes(9).toString('base64url');
  const token = /#(\S+)/.exec(cli('create-admin', email))?.[1];
  await req('POST', '/auth/invite/accept', { token, name: 'Dev Admin', password });
  const login = await req('POST', '/auth/login', { email, password });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const call = async (m, p, b, h = {}) => (await req(m, p, b, { cookie, ...h })).json();
  const group = await call('POST', '/groups', { name: 'Home' });
  for (const [name, file] of [['This PC', 'pc.token'], ['WSL', 'wsl.token']]) {
    const out = cli('host', 'add', name);
    const id = /id (\w+)\./.exec(out)?.[1];
    writeFileSync(join(DEV, file), out.trim().split('\n').pop().trim());
    const d = await call('GET', `/hosts/${id}`);
    await call('PATCH', `/hosts/${id}`, { groupId: group.id }, { 'if-match': `"${d.version}"` });
  }
  writeFileSync(adminFile, `${email}\n${password}\n`);
}

run('web', 'pnpm', ['exec', 'vite', '--port', '5173', '--strictPort'], {
  cwd: join(ROOT, 'web'),
  shell: true,
});

// Agents are built from the working tree each time: what you see is what you just changed.
const agentDir = join(ROOT, 'agent');
const exe = join(DEV, win ? 'agent.exe' : 'agent');
execFileSync('go', ['build', '-o', exe, './cmd/looq-agent'], { cwd: agentDir, stdio: 'inherit' });
mkdirSync(join(DEV, 'no-plugins'), { recursive: true });
run('agent', exe, ['--hub', HUB, '--token-file', join(DEV, 'pc.token'), '--plugins', join(DEV, 'no-plugins')]);

if (win && spawnSync('wsl.exe', ['-e', 'true']).status === 0) {
  execFileSync('go', ['build', '-o', join(DEV, 'agent-linux'), './cmd/looq-agent'], {
    cwd: agentDir,
    stdio: 'inherit',
    env: { ...process.env, GOOS: 'linux', GOARCH: 'amd64' },
  });
  const wslPath = (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`).replaceAll(String.fromCharCode(92), '/');
  const dev = wslPath(DEV);
  const script =
    `GW=$(ip route | awk '/default/{print $3}'); cp ${dev}/agent-linux /tmp/looq-agent && ` +
    `mkdir -p /tmp/no-plugins && exec /tmp/looq-agent --hub http://$GW:3000 ` +
    `--token-file ${dev}/wsl.token --plugins /tmp/no-plugins`;
  run('agent-wsl', 'wsl.exe', ['-e', 'bash', '-c', script], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
}

console.log(`
Looq dev environment
  web:   http://localhost:5173
  login: see .dev/admin.txt (first line the email, second the password)
  logs:  .dev/*.log
Ctrl+C stops everything.`);
