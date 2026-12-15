import { expect, test } from 'vitest';
import { tokenFromHash } from './token.ts';

test('token is read from the fragment', () => {
  expect(tokenFromHash('#abc123')).toBe('abc123');
  expect(tokenFromHash('abc')).toBe('abc');
  expect(tokenFromHash('')).toBeNull();
  expect(tokenFromHash('#')).toBeNull();
  expect(tokenFromHash('# ')).toBeNull();
});
