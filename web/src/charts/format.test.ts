import { expect, test } from 'vitest';
import { axisWidth, binaryIncrs, formatTick, formatValue } from './format.ts';

test('no prefix below the base, small values stay fractions', () => {
  expect(formatValue(0, 1000, 'en')).toBe('0');
  expect(formatValue(0.42, 1000, 'en')).toBe('0.42');
  expect(formatValue(0.0042, 1000, 'en')).toBe('0.0042');
  expect(formatValue(999, 1000, 'en')).toBe('999');
  expect(formatValue(12.345, 1000, 'en')).toBe('12.3');
});

test('base 1000 scales up with k, M, G, T', () => {
  expect(formatValue(1000, 1000, 'en')).toBe('1k');
  expect(formatValue(1500, 1000, 'en')).toBe('1.5k');
  expect(formatValue(2_340_000, 1000, 'en')).toBe('2.34M');
  expect(formatValue(7e9, 1000, 'en')).toBe('7G');
  expect(formatValue(3.2e12, 1000, 'en')).toBe('3.2T');
});

test('base 1024 scales up with Ki, Mi, Gi, Ti', () => {
  expect(formatValue(1024, 1024, 'en')).toBe('1Ki');
  expect(formatValue(1536, 1024, 'en')).toBe('1.5Ki');
  expect(formatValue(1024 ** 3 * 2.5, 1024, 'en')).toBe('2.5Gi');
  expect(formatValue(1024 ** 4, 1024, 'en')).toBe('1Ti');
  // 1000..1023 are not scaled: a prefix appears only from the base
  expect(formatValue(1000, 1024, 'en')).toBe('1000');
});

test('rounding up to the base moves to the next prefix', () => {
  expect(formatValue(999_600, 1000, 'en')).toBe('1M');
  expect(formatValue(999.6, 1000, 'en')).toBe('1k');
});

test('negative values keep their sign; nothing finite becomes a dash', () => {
  expect(formatValue(-1500, 1000, 'en')).toBe('-1.5k');
  expect(formatValue(Number.NaN, 1000, 'en')).toBe('–');
  expect(formatValue(Number.POSITIVE_INFINITY, 1000, 'en')).toBe('–');
});

test('values beyond tera stay in tera', () => {
  expect(formatValue(5e15, 1000, 'en')).toBe('5000T');
});

test('the decimal separator follows the language', () => {
  expect(formatValue(1500, 1000, 'ru')).toBe('1,5k');
  expect(formatValue(1500, 1000, 'en')).toBe('1.5k');
});

test('x ticks: time of day, date, month by the step', () => {
  const t = Date.UTC(2026, 10, 4, 12, 30) / 1000;
  const noon = (s: string) => /\d/.test(s);
  expect(formatTick(t, 3600, 'en')).toMatch(/:/);
  expect(formatTick(t, 86_400, 'en')).toMatch(/Nov/);
  expect(formatTick(t, 30 * 86_400, 'en')).toMatch(/Nov.*26/);
  expect(noon(formatTick(t, 3600, 'ru'))).toBe(true);
  expect(formatTick(t, 86_400, 'ru')).toMatch(/нояб/);
});

test('binary ticks are ascending powers of two covering fractions to petabytes', () => {
  const s = binaryIncrs();
  expect(s).toEqual([...s].sort((a, b) => a - b));
  expect(s).toContain(1024 ** 3);
  expect(s[0]).toBeLessThan(0.01);
});

test('threshold conditions are written with the chart rules', async () => {
  const { formatCondition } = await import('./format.ts');
  expect(formatCondition('>5', 1000, 'en')).toBe('>5');
  expect(formatCondition('>= 1610612736', 1024, 'en')).toBe('>=1.5Gi');
  expect(formatCondition('<0.5', 1000, 'ru')).toBe('<0,5');
  expect(formatCondition('>1e9', 1000, 'en')).toBe('>1G');
  expect(formatCondition('weird', 1000, 'en')).toBe('weird');
  // percent and prefixed conditions are shown as written
  expect(formatCondition('>80%', 1024, 'en')).toBe('>80%');
  expect(formatCondition('>85Gi', 1024, 'ru')).toBe('>85Gi');
});

test('axis labels follow the tick step, so neighbours differ', async () => {
  const { formatAxis } = await import('./format.ts');
  expect(formatAxis([16.8, 16.85, 16.9, 16.95], 1000, 'en')).toEqual([
    '16.8',
    '16.85',
    '16.9',
    '16.95',
  ]);
  expect(formatAxis([0, 0.5, 1, 1.5], 1000, 'ru')).toEqual(['0', '0,5', '1', '1,5']);
  expect(formatAxis([0, 250e6, 500e6], 1000, 'en')).toEqual(['0', '250M', '500M']);
  expect(formatAxis([0, 2 * 1024 ** 3, 4 * 1024 ** 3], 1024, 'en')).toEqual(['0', '2Gi', '4Gi']);
  expect(formatAxis([5], 1000, 'en')).toEqual(['5']);
});

test('sizes in bytes', async () => {
  const { formatBytes } = await import('./format.ts');
  expect(formatBytes(512, 'en')).toBe('512B');
  expect(formatBytes(1024 * 1024 * 12.3, 'en')).toBe('12.3MiB');
});

test('the vertical axis fits its widest label, with room for tick and gap', () => {
  expect(axisWidth([])).toBe(36);
  expect(axisWidth([10, 12])).toBe(36);
  expect(axisWidth([30.2, 27])).toBe(48); // 31 + 17
});
