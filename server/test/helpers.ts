import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext } from 'node:test';
import type { InjectOptions } from 'fastify';
import nodemailer from 'nodemailer';
import { type AppOptions, createApp } from '../src/app.ts';
import { hashPassword } from '../src/auth/crypto.ts';
import type { Clock } from '../src/clock.ts';
import { loadConfig } from '../src/config.ts';

/** Installation key for tests (LOOQ_SECRET_KEY). */
export const TEST_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');

export const REQUIRED_ENV = {
  LOOQ_PUBLIC_URL: 'http://localhost:5173',
  LOOQ_SECRET_KEY: TEST_SECRET_KEY,
};

export type FakeClock = Clock & { set(ms: number): void; advance(ms: number): void };

export function fakeClock(start = Date.UTC(2026, 0, 1, 9)): FakeClock {
  let t = start;
  return {
    now: () => t,
    set: (ms) => {
      t = ms;
    },
    advance: (ms) => {
      t += ms;
    },
  };
}

// t.after hooks run in registration order, so a directory would be removed before the database
// in it is closed (an open file cannot be deleted on Windows). Remove them after the whole file.
const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'looq-test-'));
  dirs.push(dir);
  return dir;
}

/** An app on a fresh database in a temporary directory; closed when the test ends. */
export async function testApp(
  t: TestContext,
  env: Record<string, string> = {},
  opts: AppOptions = {},
) {
  const config = loadConfig({ ...REQUIRED_ENV, LOOQ_DATA_DIR: tempDir(), ...env });
  const app = await createApp(config, { logger: false, ...opts });
  t.after(() => app.close());
  return app;
}

type App = Awaited<ReturnType<typeof createApp>>;

/** A password every test user has. */
export const PASSWORD = 'correct horse battery';

let userSeq = 0;

/** Creates a user directly in the database. */
export async function createUser(
  app: App,
  opts: { role?: string; email?: string; name?: string } = {},
) {
  const email = opts.email ?? `user${++userSeq}@example.com`;
  const { lastInsertRowid } = app.ctx.db
    .prepare(
      "INSERT INTO users (email, name, password_hash, role, locale, created_at) VALUES (?, ?, ?, ?, 'ru', 0)",
    )
    .run(email, opts.name ?? email, await hashPassword(PASSWORD), opts.role ?? 'user');
  return { id: Number(lastInsertRowid), email };
}

export type Client = ReturnType<typeof client>;

/** Requests as the browser client sends them: session cookie and X-Requested-With. */
export function client(app: App, cookie?: string) {
  const send = (method: InjectOptions['method'], url: string, body?: unknown, headers = {}) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { 'x-requested-with': 'looq', ...(cookie && { cookie }), ...headers },
      ...(body !== undefined && { payload: body as InjectOptions['payload'] }),
    });
  return {
    cookie,
    get: (url: string, headers?: Record<string, string>) => send('GET', url, undefined, headers),
    post: (url: string, body: unknown = {}, headers?: Record<string, string>) =>
      send('POST', url, body, headers),
    patch: (url: string, body: unknown, headers?: Record<string, string>) =>
      send('PATCH', url, body, headers),
    put: (url: string, body: unknown = {}, headers?: Record<string, string>) =>
      send('PUT', url, body, headers),
    delete: (url: string, body?: unknown, headers?: Record<string, string>) =>
      send('DELETE', url, body, headers),
  };
}

/** The session cookie of a login response. */
export function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const header = String(res.headers['set-cookie'] ?? '');
  const m = /looq_session=([^;]*)/.exec(header);
  assert.ok(m?.[1], 'no session cookie');
  return `looq_session=${m[1]}`;
}

/** A new user of the role, signed in. */
export async function loginAs(app: App, role = 'user', email?: string) {
  const user = await createUser(app, { role, email });
  const res = await client(app).post('/auth/login', { email: user.email, password: PASSWORD });
  assert.equal(res.statusCode, 200, res.body);
  return { ...user, ...client(app, sessionCookie(res)) };
}

/** If-Match with the version of a GET or PATCH response. */
export const ifMatch = (res: { json(): { version: number } }) => ({
  'if-match': `"${res.json().version}"`,
});

export type Letter = { to: string; subject: string; text: string };

/** A nodemailer transport that collects letters; fail() makes the next sends fail. */
export function mailbox() {
  const letters: Letter[] = [];
  const state = { failing: false };
  const transport = nodemailer.createTransport({
    name: 'test',
    version: '1',
    send(mail: { data: Record<string, unknown> }, done: (e: Error | null, info?: object) => void) {
      if (state.failing) return done(new Error('smtp down'));
      const { to, subject, text } = mail.data;
      letters.push({ to: String(to), subject: String(subject), text: String(text) });
      done(null, { messageId: 'test' });
    },
  } as never);
  return { transport, letters, fail: (on = true) => (state.failing = on) };
}

/** A token that passes the shape check of the bot token. */
export const BOT_TOKEN = `123456:${'a'.repeat(30)}`;

type TgUpdate = { update_id: number; message?: { chat: { id: number }; text?: string } };

/** The Telegram Bot API in place of the network: records messages, serves queued updates. */
export function fakeTelegram() {
  const sent: { chat: string; text: string }[] = [];
  const updates: TgUpdate[] = [];
  const state = {
    username: 'looq_test_bot',
    /** Answer to getMe and sendMessage: an error of Telegram. */
    error: undefined as { code: number; description: string } | undefined,
    sendError: undefined as { code: number; description: string } | undefined,
  };
  const reply = (body: object) => new Response(JSON.stringify(body));
  const fetchFn = async (url: string | URL | Request, init?: RequestInit) => {
    const method = /\/(\w+)$/.exec(String(url))?.[1];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const fail = (e: { code: number; description: string }) =>
      reply({ ok: false, error_code: e.code, description: e.description });
    if (method === 'getMe') {
      return state.error
        ? fail(state.error)
        : reply({ ok: true, result: { username: state.username } });
    }
    if (method === 'sendMessage') {
      if (state.sendError) return fail(state.sendError);
      sent.push({ chat: String(body.chat_id), text: body.text });
      return reply({ ok: true, result: {} });
    }
    // getUpdates: queued updates now, otherwise wait until the poll is aborted
    if (updates.length > 0) return reply({ ok: true, result: updates.splice(0) });
    return new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  };
  return { fetch: fetchFn as typeof fetch, sent, updates, state };
}
