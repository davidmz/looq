import { expect, test } from 'vitest';
import { describeData } from './journal.ts';

test('strings stay plain, other values are compact JSON', () => {
  expect(describeData({ id: 'b1', size: 12, ok: true, errors: ['x'] })).toBe(
    'id: b1, size: 12, ok: true, errors: ["x"]',
  );
  expect(describeData({})).toBe('');
});
