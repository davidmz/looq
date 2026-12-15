// The send loop (ARCHITECTURE §8.6): a recipient's pending rows become one message per channel.
// Access and mutes are checked again here, so a revoked grant stops messages that
// are already queued.
import { hostScope, inScope } from '../access.ts';
import type { Ctx } from '../app.ts';
import { nowSec } from '../clock.ts';
import type { HostRow } from '../hosts/hosts.ts';
import { whenIdle } from '../maintenance/idle.ts';
import { logEvent } from '../system-events.ts';
import { getUser, type UserRow } from '../users/users.ts';
import { isMuted } from './queue.ts';
import { TelegramError } from './telegram.ts';
import { describe, type Item, stateMark, TEXTS } from './texts.ts';

/** Pauses before each retry, seconds; after the last one the row is failed. */
export const RETRY_SEC = [60, 300, 1800, 7200, 43_200];

type OutboxRow = {
  id: number;
  user_id: number;
  channel: 'email' | 'telegram';
  host_id: number;
  series_id: number | null;
  payload: string;
  attempts: number;
};

/** Whether the row may still be sent to the user. */
function allowed(ctx: Ctx, user: UserRow, row: OutboxRow, item: Item, now: number): boolean {
  if (user.disabled_at !== null) return false;
  if (row.channel === 'email' && !(user.notify_email && ctx.mailer)) return false;
  if (
    row.channel === 'telegram' &&
    !ctx.db.prepare('SELECT 1 FROM telegram_links WHERE user_id = ?').get(user.id)
  ) {
    return false;
  }
  const host = ctx.db.prepare('SELECT * FROM hosts WHERE id = ?').get(row.host_id) as HostRow;
  if (host.archived_at !== null || host.deleted_at !== null) return false;
  const scope = hostScope(ctx.db, user, host);
  if (!scope) return false;
  if (item.report) {
    const r = ctx.db
      .prepare('SELECT category FROM reports WHERE id = ? AND host_id = ?')
      .get(item.report.id, host.id) as { category: string } | undefined;
    if (!r || !inScope(scope, r.category) || !inScope(scope, item.report.category)) return false;
  }
  if (row.series_id !== null) {
    const g = ctx.db
      .prepare(
        'SELECT g.category, g.hidden FROM series s JOIN graphs g ON g.id = s.graph_id WHERE s.id = ?',
      )
      .get(row.series_id) as { category: string; hidden: number };
    if (g.hidden || !inScope(scope, g.category)) return false;
  }
  return !isMuted(ctx.db, user.id, host.id, row.series_id, now);
}

/** The message for a recipient: a line and a link per item. */
export function render(
  ctx: Ctx,
  user: UserRow,
  items: Item[],
): { subject: string; text: string; mark: string } {
  const t = TEXTS[user.locale];
  const link = (i: Item) =>
    `${ctx.config.publicUrl}/hosts/${i.hostId}${i.graph ? `/graphs/${i.graph.key}` : i.report ? `?c=${i.report.category}` : ''}`;
  const lines = items.map((i) => describe(user.locale, i));
  const subject = `[Looq] ${items.length === 1 ? (lines[0] as string) : t.many(items.length)}`;
  const text = items.map((i, n) => `${lines[n]}\n${link(i)}`).join('\n\n');
  return { subject, text: `${text}\n`, mark: stateMark(items) };
}

async function deliver(
  ctx: Ctx,
  user: UserRow,
  channel: OutboxRow['channel'],
  m: { subject: string; text: string; mark: string },
) {
  if (channel === 'email') {
    if (!ctx.mailer) throw new Error('mail is not configured');
    await ctx.mailer.sendMail({ to: user.email, subject: m.subject, text: m.text });
    return;
  }
  const api = ctx.telegram.api();
  const link = ctx.db
    .prepare('SELECT chat_id FROM telegram_links WHERE user_id = ?')
    .get(user.id) as {
    chat_id: string;
  };
  if (!api) throw new Error('Telegram is not configured');
  // The message opens with a circle colored by the worst final state.
  const full = `${m.mark} ${m.text}`;
  // The Bot API takes up to 4096 characters.
  const text = full.length > 4000 ? `${full.slice(0, 3990)}\n…` : full;
  await api.sendMessage(link.chat_id, text);
}

/** Sends everything due; returns the number of messages sent. */
export async function sendPending(ctx: Ctx): Promise<number> {
  const now = nowSec(ctx.clock);
  const rows = ctx.db
    .prepare(
      "SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT 500",
    )
    .all(now) as OutboxRow[];
  const groups = new Map<string, OutboxRow[]>();
  for (const r of rows) {
    const key = `${r.user_id}:${r.channel}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const setStatus = (ids: number[], status: string, error: string | null = null) => {
    for (const id of ids) {
      ctx.db
        .prepare('UPDATE outbox SET status = ?, last_error = ?, sent_at = ? WHERE id = ?')
        .run(status, error, status === 'sent' ? now : null, id);
    }
  };

  let sent = 0;
  for (const group of groups.values()) {
    // Status writes wait for a VACUUM, so a message is never sent again for a lost write.
    await whenIdle(ctx);
    const first = group[0] as OutboxRow;
    const user = getUser(ctx.db, first.user_id) as UserRow;
    const keep = group
      .map((row) => ({ row, item: JSON.parse(row.payload) as Item }))
      .filter(({ row, item }) => allowed(ctx, user, row, item, now));
    const ids = keep.map(({ row }) => row.id);
    setStatus(
      group.filter((r) => !ids.includes(r.id)).map((r) => r.id),
      'cancelled',
    );
    if (keep.length === 0) continue;
    let failure: unknown;
    try {
      await deliver(
        ctx,
        user,
        first.channel,
        render(
          ctx,
          user,
          keep.map(({ item }) => item),
        ),
      );
    } catch (e) {
      failure = e ?? new Error('delivery failed');
    }
    await whenIdle(ctx);
    if (failure === undefined) {
      setStatus(ids, 'sent');
      sent++;
    } else {
      const e = failure;
      const error = (e as Error).message;
      if (e instanceof TelegramError && e.code === 403) {
        // The user blocked the bot: the link is gone and nothing more is queued for it.
        setStatus(ids, 'cancelled', error);
        ctx.db.prepare('DELETE FROM telegram_links WHERE user_id = ?').run(user.id);
        logEvent(ctx, 'telegram.blocked', user.id, { error });
        continue;
      }
      for (const { row: r } of keep) {
        const pause = RETRY_SEC[r.attempts];
        if (pause === undefined) {
          setStatus([r.id], 'failed', error);
          logEvent(ctx, 'notify.failed', null, {
            outboxId: r.id,
            userId: user.id,
            channel: r.channel,
            error,
          });
        } else {
          ctx.db
            .prepare(
              'UPDATE outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?',
            )
            .run(r.attempts + 1, now + pause, error, r.id);
        }
      }
    }
  }
  return sent;
}

/** Sent, failed and cancelled rows go after 30 days; a pending row is never dropped. */
export function purgeOutbox(ctx: Ctx): void {
  ctx.db
    .prepare("DELETE FROM outbox WHERE status != 'pending' AND created_at < ?")
    .run(nowSec(ctx.clock) - 30 * 86_400);
}
