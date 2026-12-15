import type { Locale } from './i18n.tsx';

/** Replaces {name} placeholders. */
export function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => String(vars[k] ?? m));
}

/**
 * Unix seconds in the user's language: "12:30" when on the same local day as now,
 * otherwise "4 нояб., 12:30".
 */
export function formatTime(sec: number, locale: Locale, nowMs = Date.now()): string {
  const date = new Date(sec * 1000);
  const now = new Date(nowMs);
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
  ).format(date);
}

/** Unix seconds as a full local timestamp for tooltips: "15 дек. 2026 г., 12:03:45". */
export function formatFullTime(sec: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(sec * 1000);
}

const regionNames: Partial<Record<Locale, Intl.DisplayNames>> = {};

/** Localized name of an ISO 3166-1 alpha-2 country code ("DE" → "Германия" / "Germany"). */
export function formatCountry(code: string | null | undefined, locale: Locale): string | null {
  if (!code) return null;
  let dn = regionNames[locale];
  if (!dn) {
    dn = new Intl.DisplayNames([locale], { type: 'region' });
    regionNames[locale] = dn;
  }
  try {
    return dn.of(code) ?? code;
  } catch {
    return code;
  }
}
