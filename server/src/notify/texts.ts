// Everything the server says to a person in a message, in the recipient's language.
import type { Locale } from '../config.ts';

/** What a notification is about; a snapshot taken when it was queued. */
export type Item = {
  /** event: a state changed; resume: a mute ended; remind: still critical. */
  kind: 'event' | 'resume' | 'remind';
  host: string;
  /** Public id of the host, for the link. */
  hostId: string;
  graph?: { key: string; title: string; base: number; vlabel: string };
  report?: { id: number; title: string; category: string };
  field?: string;
  /** Series: ok, warning, critical, unknown. Host: up, down. */
  from: string | null;
  to: string;
  /** In graph units (a rate for a counter). */
  value: number | null;
  condition: string | null;
};

const SI = ['', 'k', 'M', 'G', 'T', 'P'];
const IEC = ['', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi'];
const short = (n: number) => String(Number(n.toPrecision(3)));

/** A value with the graph's unit; bytes and bits are scaled by the graph's base (1000 or 1024). */
export function formatValue(value: number, base: number, vlabel: string): string {
  if (vlabel.includes('%')) return `${short(value)} %`;
  const unit = vlabel.replace(/^bytes/, 'B');
  if (!/^(B|bit)/.test(unit)) return vlabel ? `${short(value)} ${vlabel}` : short(value);
  const prefixes = base === 1024 ? IEC : SI;
  let n = value;
  let i = 0;
  while (Math.abs(n) >= base && i < prefixes.length - 1) {
    n /= base;
    i++;
  }
  return `${short(n)} ${prefixes[i]}${unit}`;
}

type Texts = {
  states: Record<string, string>;
  muteEnded: string;
  reminder: string;
  now: string;
  many: (n: number) => string;
  hostWord: (host: string, to: string) => string;
  invite: { subject: string; text: (link: string, days: number) => string };
  reset: { subject: string; text: (link: string, minutes: number) => string };
  bot: { linked: string; badCode: string; help: string };
};

const ru: Texts = {
  states: {
    ok: 'в норме',
    warning: 'предупреждение',
    critical: 'критично',
    unknown: 'нет данных',
    up: 'на связи',
    down: 'недоступна',
  },
  muteEnded: 'Заглушка закончилась',
  reminder: 'Напоминание',
  now: 'сейчас',
  many: (n) => `событий: ${n}`,
  hostWord: (host, to) => `${host}: ${to === 'down' ? 'недоступна' : 'снова на связи'}`,
  invite: {
    subject: 'Приглашение в Looq',
    text: (link, days) =>
      `Вас приглашают в Looq. Откройте ссылку и задайте пароль (действует ${days} дн.):\n\n${link}\n`,
  },
  reset: {
    subject: 'Сброс пароля Looq',
    text: (link, minutes) =>
      `Чтобы задать новый пароль, откройте ссылку (действует ${minutes} мин.):\n\n${link}\n\nЕсли вы не просили сброс, проигнорируйте письмо.\n`,
  },
  bot: {
    linked: 'Готово: уведомления Looq будут приходить сюда.',
    badCode: 'Код не подошёл или устарел. Получите новую ссылку в профиле Looq.',
    help: 'Чтобы привязать чат, откройте ссылку из профиля Looq.',
  },
};

const en: Texts = {
  states: {
    ok: 'ok',
    warning: 'warning',
    critical: 'critical',
    unknown: 'no data',
    up: 'up',
    down: 'down',
  },
  muteEnded: 'Mute ended',
  reminder: 'Reminder',
  now: 'now',
  many: (n) => `${n} events`,
  hostWord: (host, to) => `${host}: ${to === 'down' ? 'is down' : 'is back up'}`,
  invite: {
    subject: 'Invitation to Looq',
    text: (link, days) =>
      `You are invited to Looq. Open the link and set a password (valid for ${days} days):\n\n${link}\n`,
  },
  reset: {
    subject: 'Looq password reset',
    text: (link, minutes) =>
      `To set a new password open the link (valid for ${minutes} minutes):\n\n${link}\n\nIf you did not ask for a reset, ignore this email.\n`,
  },
  bot: {
    linked: 'Done: Looq notifications will come here.',
    badCode: 'The code is wrong or expired. Get a new link in your Looq profile.',
    help: 'To link this chat open the link from your Looq profile.',
  },
};

export const TEXTS: Record<Locale, Texts> = { ru, en };

const SEVERITY: Record<string, number> = {
  ok: 0,
  up: 0,
  unknown: 1,
  warning: 2,
  critical: 3,
  down: 3,
};
const MARKS = ['🟢', '⚫', '🟡', '🔴'];

/** A circle for the worst final state among the items: green, black (no data), yellow or red. */
export function stateMark(items: Item[]): string {
  return MARKS[Math.max(0, ...items.map((i) => SEVERITY[i.to] ?? 1))] as string;
}

/** One line about an item: where, what changed, the value and the condition that fired. */
export function describe(locale: Locale, i: Item): string {
  const t = TEXTS[locale];
  const prefix =
    i.kind === 'resume' ? `${t.muteEnded}. ` : i.kind === 'remind' ? `${t.reminder}. ` : '';
  const state = (s: string) => t.states[s] ?? s;
  const change =
    i.kind === 'event' && i.from !== null
      ? `${state(i.from)} → ${state(i.to)}`
      : `${t.now} ${state(i.to)}`;
  if (i.report) return `${prefix}${i.host} · ${i.report.title}: ${change}`;
  if (!i.graph) return `${prefix}${t.hostWord(i.host, i.to)}`;
  const value = i.value === null ? '' : `, ${formatValue(i.value, i.graph.base, i.graph.vlabel)}`;
  const cond = i.condition ? ` (${i.condition})` : '';
  return `${prefix}${i.host} · ${i.graph.title} / ${i.field}: ${change}${value}${cond}`;
}
