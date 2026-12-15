// Test helpers that talk to the real Hub: users through the CLI and the API, hosts and metrics.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { API_URL, hubEnv, SERVER_DIR } from './env.ts';

export const SINK_URL = 'http://localhost:2527';
export const PASSWORD = 'correct horse battery';

export const uniq = (prefix: string) => `${prefix}-${randomBytes(3).toString('hex')}`;

function cli(...args: string[]): string {
  return execFileSync(
    'node',
    ['--disable-warning=ExperimentalWarning', `${SERVER_DIR}/src/cli.ts`, ...args],
    { env: { ...process.env, ...hubEnv }, encoding: 'utf8' },
  );
}

/** A fresh administrator invitation (`create-admin`); returns the token from the link fragment. */
export function inviteToken(email: string): string {
  const token = /#(\S+)/.exec(cli('create-admin', email))?.[1];
  if (!token) throw new Error('no invite link in the CLI output');
  return token;
}

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'looq', ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${await res.text()}`);
  return res;
}

/** An administrator with a known password, ready to log in. */
export async function createAdmin(prefix = 'admin') {
  const email = `${uniq(prefix)}@example.com`;
  await post('/auth/invite/accept', {
    token: inviteToken(email),
    name: 'Test Admin',
    password: PASSWORD,
  });
  return { email, password: PASSWORD };
}

/** A host created by the CLI; the agent token is shown once. */
export function addHost(name: string): { id: string; token: string } {
  const out = cli('host', 'add', name);
  const id = /id (\w+)\./.exec(out)?.[1];
  const token = out.trim().split('\n').pop()?.trim();
  if (!id || !token) throw new Error(`unexpected CLI output: ${out}`);
  return { id, token };
}

/** One agent packet (ARCHITECTURE §4): raw plugin output split by `@ts` / `@plugin`. */
export async function sendMetrics(token: string, body: string) {
  const res = await fetch(`${API_URL}/api/v1/metrics`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain; charset=utf-8' },
    body,
  });
  if (!res.ok) throw new Error(`POST /metrics: ${res.status} ${await res.text()}`);
}

/** The text of the latest mail to an address, once it arrives. */
export async function mailTo(address: string, tries = 40): Promise<string> {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(`${SINK_URL}/mail?to=${encodeURIComponent(address)}`);
    if (res.ok) return res.text();
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no mail to ${address}`);
}

/** One measurement of one plugin as it appears in an agent packet. */
export const packet = (ts: number, ...plugins: string[]) =>
  `@version 0.1.0\n@os linux\n@arch amd64\n@ts ${ts}\n${plugins.join('')}`;

export const nowSec = () => Math.floor(Date.now() / 1000);

/** An API session of a user, for arranging data (groups, host placement) that the UI cannot yet. */
export async function apiAs(user: { email: string; password: string }) {
  const login = await post('/auth/login', { email: user.email, password: user.password });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(`${API_URL}/api/v1${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        'x-requested-with': 'looq',
        cookie,
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
}

/**
 * Sends `count` measurements ending at `end`, `step` seconds apart, in one packet. `plugins(i)` is
 * the plugin output for measurement i (0 is the oldest).
 */
export async function backfill(
  token: string,
  opts: { count: number; step?: number; end?: number; skip?: (i: number) => boolean },
  plugins: (i: number) => string,
) {
  const step = opts.step ?? 10;
  const end = opts.end ?? nowSec();
  let body = '@version 0.1.0\n@os linux\n@arch amd64\n';
  for (let i = 0; i < opts.count; i++) {
    if (opts.skip?.(i)) continue;
    body += `@ts ${end - (opts.count - 1 - i) * step}\n${plugins(i)}`;
  }
  await sendMetrics(token, body);
}

/** A user with the role "user", invited by an administrator, ready to log in. */
export async function createUser(admin: { email: string; password: string }, prefix = 'user') {
  const call = await apiAs(admin);
  const email = `${uniq(prefix)}@example.com`;
  const invite = (await call('POST', '/invites', { email, role: 'user' })) as { link: string };
  const token = /#(\S+)/.exec(invite.link)?.[1];
  await post('/auth/invite/accept', { token, name: 'Test User', password: PASSWORD });
  return { email, password: PASSWORD };
}
