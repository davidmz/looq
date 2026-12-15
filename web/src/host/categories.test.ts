import { expect, test } from 'vitest';
import { sortCategories } from './categories.ts';

test('system, disk, network first, then the rest alphabetically', () => {
  const keys = ['sensors', 'network', 'apache', 'disk', 'other', 'system'].map((key) => ({ key }));
  expect(sortCategories(keys).map((c) => c.key)).toEqual([
    'system',
    'disk',
    'network',
    'apache',
    'other',
    'sensors',
  ]);
  expect(sortCategories([])).toEqual([]);
});

test('the input is not reordered in place', () => {
  const input = [{ key: 'b' }, { key: 'system' }];
  sortCategories(input);
  expect(input[0]?.key).toBe('b');
});
