import { expect, test } from 'vitest';
import { conditionValue, isPercent, maxKind, maxValue, thresholdLines } from './thresholds.ts';

const f = (
  key: string,
  last: number | null,
  o: { max?: string; warning?: string[]; critical?: string[] } = {},
) => ({
  key,
  max: o.max ?? null,
  last: last === null ? null : { value: last },
  warning: o.warning ?? [],
  critical: o.critical ?? [],
});

test('the number of a condition, with unit prefixes', () => {
  expect(conditionValue('>80')).toBe(80);
  expect(conditionValue('>= 0.5')).toBe(0.5);
  expect(conditionValue('<-3')).toBe(-3);
  expect(conditionValue('<1e9')).toBe(1e9);
  expect(conditionValue('>85Gi')).toBe(85 * 1024 ** 3);
  expect(conditionValue('<500M')).toBe(500e6);
  expect(conditionValue('>2k')).toBe(2000);
  expect(conditionValue('>2Ki')).toBe(2048);
  expect(conditionValue('>85g')).toBeNull();
  expect(conditionValue('nonsense')).toBeNull();
  expect(conditionValue('>')).toBeNull();
});

test('a condition in % is a share of the max, and nowhere without a positive one', () => {
  expect(isPercent('>80%')).toBe(true);
  expect(isPercent('>80')).toBe(false);
  expect(conditionValue('>80%', 200)).toBe(160);
  expect(conditionValue('>80%')).toBeNull();
  expect(conditionValue('>80%', 0)).toBeNull();
});

test('the max of a field: its number, another field, the stack total or none', () => {
  const fields = [f('used', 30, { max: 'limit' }), f('limit', 100), f('free', 70, { max: '50' })];
  expect(maxKind(fields[0] as never, false)).toEqual({ kind: 'field', key: 'limit' });
  expect(maxKind(fields[2] as never, false)).toEqual({ kind: 'number', value: 50 });
  expect(maxKind(f('x', 1), true)).toEqual({ kind: 'stack' });
  expect(maxKind(f('x', 1), false)).toBeNull();
  expect(maxValue(fields[0] as never, fields, false)).toBe(100);
  expect(maxValue(fields[2] as never, fields, false)).toBe(50);
  expect(maxValue(f('x', 1), fields, true)).toBe(200);
  expect(maxValue(f('x', 1), fields, false)).toBeNull();
  // the referenced field has no value yet
  expect(maxValue(f('used', 1, { max: 'limit' }), [f('limit', null)], false)).toBeNull();
});

test('lines are drawn where the condition lies now; merged, sorted, critical wins a shared value', () => {
  expect(
    thresholdLines(
      [
        f('a', 1, { warning: ['>70', 'junk'], critical: ['>90'] }),
        f('b', 1, { warning: ['>90', '<5'] }),
      ],
      false,
    ),
  ).toEqual([
    { value: 5, level: 'warning' },
    { value: 70, level: 'warning' },
    { value: 90, level: 'critical' },
  ]);
  expect(thresholdLines([], false)).toEqual([]);
});

test('lines in % follow the max of the latest sample, units are multiplied out', () => {
  const fields = [
    f('used', 50, { max: 'limit', warning: ['>80%'], critical: ['>=95%', '>1Gi'] }),
    f('limit', 200),
  ];
  expect(thresholdLines(fields, false)).toEqual([
    { value: 160, level: 'warning' },
    { value: 190, level: 'critical' },
    { value: 1024 ** 3, level: 'critical' },
  ]);
  // a stack: 80% of the total of used and free
  const stack = [f('used', 60, { warning: ['>50%'] }), f('free', 40)];
  expect(thresholdLines(stack, true)).toEqual([{ value: 50, level: 'warning' }]);
  // no max known: a line in % is not drawn, the absolute one is
  expect(thresholdLines([f('t', 1, { warning: ['>50%'], critical: ['>9'] })], false)).toEqual([
    { value: 9, level: 'critical' },
  ]);
});
