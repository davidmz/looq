import { expect, test } from 'vitest';
import { parsePeriod, periodRange } from './periods.ts';

test('every period ends now and goes back by its length', () => {
  expect(periodRange('h3', 1000_000)).toEqual({ from: 1000_000 - 10_800, to: 1000_000 });
  expect(periodRange('day', 1000_000).to - periodRange('day', 1000_000).from).toBe(86_400);
  expect(periodRange('year', 5e8).to - periodRange('year', 5e8).from).toBe(365 * 86_400);
});

test('an unknown period falls back to three hours', () => {
  expect(parsePeriod('week')).toBe('week');
  expect(parsePeriod('decade')).toBe('h3');
  expect(parsePeriod(null)).toBe('h3');
});
