// Telegram: the Bot API through fetch, long polling (the Hub needs no public address for the bot)
// and linking a chat with a one-time code from a deep link.
import { randomBytes } from 'node:crypto';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import type { Ctx } from '../app.ts';
import { decryptSecret, encryptSecret } from '../auth/crypto.ts';
import { nowSec } from '../clock.ts';
import type { Db } from '../db/db.ts';
import { whenIdle } from '../maintenance/idle.ts';
import { getSetting, setSetting } from '../settings.ts';
import { logEvent } from '../system-events.ts';
import { getUser } from '../users/users.ts';
import { TEXTS } from './texts.ts';

export class TelegramError extends Error {
  readonly code: number;
  constructor(code: number, description: string) {
    super(`Telegram ${code}: ${description}`);
    this.code = code;
  }
}

export type Update = { update_id: number; message?: { chat: { id: number }; text?: string } };

/** fetch that goes through an HTTP proxy (using undici's own fetch so ProxyAgent matches its dispatcher ABI on Node 24+). */
export function proxiedFetch(proxy: string): typeof fetch {
  const dispatcher = new ProxyAgent(proxy);
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    undiciFetch(
      input as Parameters<typeof undiciFetch>[0],
      { ...init, dispatcher } as Parameters<typeof undiciFetch>[1],
    )) as unknown as typeof fetch;
}

export type TelegramApi = {
  getMe(): Promise<{ username: string }>;
  sendMessage(chatId: string, text: string): Promise<void>;
  getUpdates(offset: number, timeoutSec: number, signal?: AbortSignal): Promise<Update[]>;
};

/** The bot's number: the part of the token before the colon. */
const botId = (token: string) => token.split(':')[0];

/** <id>:<secret>, as BotFather issues it. */
export const BOT_TOKEN = /^\d{1,20}:[\w-]{20,}$/;

export function createTelegramApi(token: string, fetchFn: typeof fetch = fetch): TelegramApi {
  async function call<T>(method: string, body: object, signal?: AbortSignal): Promise<T> {
    const res = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const json = (await res.json()) as {
      ok: boolean;
      result: T;
      error_code?: number;
      description?: string;
    };
    if (!json.ok)
      throw new TelegramError(json.error_code ?? res.status, json.description ?? 'error');
    return json.result;
  }
  return {
    getMe: () => call('getMe', {}),
    async sendMessage(chatId, text) {
      await call('sendMessage', {
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
      });
    },
    getUpdates: (offset, timeout, signal) =>
      call('getUpdates', { offset, timeout, allowed_updates: ['message'] }, signal),
  };
}

const CODE_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
export const newLinkCode = () => [...randomBytes(8)].map((b) => CODE_ALPHABET[b & 31]).join('');

export type TelegramBot = ReturnType<typeof createTelegramBot>;

/**
 * The installation's bot: the token lives in `settings`, encrypted. Polling starts only on
 * startPolling(), so tests and the CLI never reach out to the network.
 */
export function createTelegramBot(db: Db, key: Buffer, fetchFn: typeof fetch = fetch) {
  let api: TelegramApi | undefined;
  let username: string | null = null;
  let offset = 0;
  let closed = true;
  let inflight: AbortController | undefined;
  let wake: (() => void) | undefined;

  function load() {
    const stored = getSetting(db, 'telegram_token');
    // null: the token was encrypted with another key; an admin enters it again.
    const token = stored ? decryptSecret(key, stored) : null;
    api = token ? createTelegramApi(token, fetchFn) : undefined;
    username = api ? (getSetting(db, 'telegram_bot') ?? null) : null;
    offset = 0;
    inflight?.abort();
    wake?.();
  }
  load();

  return {
    api: () => api,
    username: () => username,

    /** Checks the token with getMe and keeps it. Throws when Telegram refuses it. */
    async set(token: string): Promise<string> {
      const me = await createTelegramApi(token, fetchFn).getMe();
      // Chats and codes of another bot mean nothing to this one; a new token of the same bot
      // (BotFather revoke) keeps them.
      const stored = getSetting(db, 'telegram_token');
      const old = stored ? decryptSecret(key, stored) : null;
      if (old === null || botId(old) !== botId(token)) {
        db.prepare('DELETE FROM telegram_links').run();
        db.prepare('DELETE FROM telegram_codes').run();
      }
      setSetting(db, 'telegram_token', encryptSecret(key, token));
      setSetting(db, 'telegram_bot', me.username);
      load();
      return me.username;
    },

    clear() {
      db.prepare("DELETE FROM settings WHERE key IN ('telegram_token', 'telegram_bot')").run();
      load();
    },

    /** The polling loop; ends with stopPolling(). */
    startPolling(ctx: Ctx, pauseMs = { idle: 5000, error: 5000, conflict: 60_000 }) {
      closed = false;
      const sleep = (ms: number) =>
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ms);
          wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
      void (async () => {
        while (!closed) {
          const current = api;
          if (!current) {
            await sleep(pauseMs.idle);
            continue;
          }
          inflight = new AbortController();
          try {
            for (const update of await current.getUpdates(offset, 30, inflight.signal)) {
              offset = update.update_id + 1;
              await whenIdle(ctx);
              await handleUpdate(ctx, update).catch(() => {});
            }
          } catch (e) {
            if (closed) return;
            if (inflight.signal.aborted) continue; // the token changed: poll with the new one
            // 409: another installation polls the same bot
            if (e instanceof TelegramError && e.code === 409) {
              logEvent(ctx, 'telegram.conflict', null, { error: e.message });
              await sleep(pauseMs.conflict);
            } else await sleep(pauseMs.error);
          }
        }
      })();
    },

    stopPolling() {
      closed = true;
      inflight?.abort();
      wake?.();
    },
  };
}

/** One message to the bot. The bot understands only /start <code>. */
export async function handleUpdate(ctx: Ctx, update: Update): Promise<void> {
  const api = ctx.telegram.api();
  const message = update.message;
  if (!api || !message?.text) return;
  const chatId = String(message.chat.id);
  const code = /^\/start\s+([0-9a-z]{8})$/.exec(message.text.trim())?.[1];
  const row = code
    ? (ctx.db
        .prepare('SELECT user_id FROM telegram_codes WHERE code = ? AND expires_at > ?')
        .get(code, nowSec(ctx.clock)) as { user_id: number } | undefined)
    : undefined;
  if (!row) {
    const t = TEXTS[ctx.config.defaultLocale].bot;
    await api.sendMessage(chatId, code ? t.badCode : t.help);
    return;
  }
  ctx.db.prepare('DELETE FROM telegram_codes WHERE code = ?').run(code as string);
  ctx.db
    .prepare(
      `INSERT INTO telegram_links (user_id, chat_id, linked_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET chat_id = excluded.chat_id, linked_at = excluded.linked_at`,
    )
    .run(row.user_id, chatId, nowSec(ctx.clock));
  logEvent(ctx, 'telegram.linked', row.user_id);
  const user = getUser(ctx.db, row.user_id);
  await api.sendMessage(chatId, TEXTS[user?.locale ?? ctx.config.defaultLocale].bot.linked);
}
