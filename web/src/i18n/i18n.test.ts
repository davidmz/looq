import { expect, test } from 'vitest';
import { en } from './en.ts';
import { fmt, formatCountry, formatFullTime, formatTime } from './format.ts';
import { detectLocale } from './i18n.tsx';
import { ru } from './ru.ts';

function paths(o: object, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'object' ? paths(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}

test('both dictionaries have the same keys and no empty texts', () => {
  expect(paths(en)).toEqual(paths(ru));
  for (const dict of [ru, en]) for (const p of paths(dict)) expect(p).toBeTruthy();
  const empty = (o: object): boolean =>
    Object.values(o).some((v) => (typeof v === 'object' ? empty(v) : v === ''));
  expect(empty(ru) || empty(en)).toBe(false);
});

test('placeholders are the same in both languages', () => {
  const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
  const flat = (o: object): string[] =>
    Object.values(o).flatMap((v) => (typeof v === 'object' ? flat(v) : [v as string]));
  const [a, b] = [flat(ru), flat(en)];
  a.forEach((s, i) => {
    expect(ph(s)).toBe(ph(b[i] as string));
  });
});

test('language detection, templates and country names', () => {
  expect(detectLocale(['ru-RU', 'en'])).toBe('ru');
  expect(detectLocale(['de'])).toBe('en');
  expect(detectLocale([])).toBe('en');
  expect(fmt('с {time}', { time: '12:00' })).toBe('с 12:00');
  expect(fmt('{a}', {})).toBe('{a}');
  expect(formatCountry('DE', 'ru')).toBe('Германия');
  expect(formatCountry('DE', 'en')).toBe('Germany');
  expect(formatCountry(null, 'ru')).toBeNull();
  expect(formatCountry('not-a-code', 'en')).toBe('not-a-code');
});

test('time formatting omits the date on the same local day', () => {
  const sameDay = new Date(2026, 11, 15, 12, 3, 45);
  const now = new Date(2026, 11, 15, 18, 0, 0).getTime();
  const prevDay = new Date(2026, 11, 14, 12, 3, 45);

  const todayRu = formatTime(sameDay.getTime() / 1000, 'ru', now);
  expect(todayRu).toBe('12:03');

  const yesterdayRu = formatTime(prevDay.getTime() / 1000, 'ru', now);
  expect(yesterdayRu).toContain('14');
  expect(yesterdayRu).toContain('12:03');

  expect(formatFullTime(sameDay.getTime() / 1000, 'en')).toContain('2026');
});

test('tests get a working localStorage (a temp file from vite.config.ts)', () => {
  localStorage.setItem('looq-probe', '1');
  expect(localStorage.getItem('looq-probe')).toBe('1');
  localStorage.removeItem('looq-probe');
});
