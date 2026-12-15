import { expect, test } from 'vitest';
import {
  conditionsText,
  parseConditions,
  percentHelp,
  percentWithoutMax,
  sameConditions,
} from './conditions.ts';

test('commas and new lines separate conditions, blanks are dropped', () => {
  expect(parseConditions('>80, >=90')).toEqual(['>80', '>=90']);
  expect(parseConditions(' <5\n>80 ,, ')).toEqual(['<5', '>80']);
  expect(parseConditions('')).toEqual([]);
});

test('round trip and comparison', () => {
  expect(parseConditions(conditionsText(['>1', '<0']))).toEqual(['>1', '<0']);
  expect(sameConditions(['>1'], ['>1'])).toBe(true);
  expect(sameConditions(['>1'], ['>2'])).toBe(false);
  expect(sameConditions(['>1', '<0'], ['<0', '>1'])).toBe(false);
});

test('what % is a share of, for the editor hint', () => {
  const used = { key: 'used', label: 'Used', max: 'limit', last: null, warning: [], critical: [] };
  const limit = { ...used, key: 'limit', label: 'Limit', max: null };
  expect(percentHelp(used, [used, limit], false)).toEqual({ kind: 'field', label: 'Limit' });
  expect(percentHelp({ ...used, max: 'gone' }, [used], false)).toEqual({
    kind: 'field',
    label: 'gone',
  });
  expect(percentHelp({ ...used, max: '100' }, [used], false)).toEqual({
    kind: 'number',
    value: 100,
  });
  expect(percentHelp(limit, [limit], true)).toEqual({ kind: 'stack' });
  expect(percentHelp(limit, [limit], false)).toEqual({ kind: 'none' });
});

test('a % condition without a max cannot be saved; units and plain numbers can', () => {
  const none = { kind: 'none' } as const;
  expect(percentWithoutMax(['>80%'], none)).toBe(true);
  expect(percentWithoutMax(['>80', '<500M'], none)).toBe(false);
  expect(percentWithoutMax(['>80%'], { kind: 'stack' })).toBe(false);
});
