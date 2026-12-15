import { describe, expect, it, test } from 'vitest';
import { scaleCap, yBounds } from './scale.ts';

test('non-negative data starts at zero', () => {
  expect(yBounds(false, 57.5, 62)).toEqual([0, 62 * 1.05]);
  expect(yBounds(true, 0, 10)).toEqual([0, 10.5]);
});

test('an all-zero or empty graph gets 0..1', () => {
  expect(yBounds(false, 0, 0)).toEqual([0, 1]);
  expect(yBounds(false, null, null)).toEqual([0, 1]);
});

test('data with negative values keeps the autoscale margin', () => {
  expect(yBounds(false, -10, 10)).toEqual([-12, 12]);
  expect(yBounds(false, -5, -5)).toEqual([-5.5, -4.5]);
  expect(yBounds(false, -1, -1)).toEqual([-1.1, -0.9]);
});

describe('yBounds with a declared maximum', () => {
  it('small values keep their own scale', () => {
    expect(yBounds(false, 1, 5, 100)).toEqual([0, 5 * 1.05]);
  });

  it('from 20% of the maximum on, the scale runs up to it', () => {
    expect(yBounds(false, 15, 20, 100)).toEqual([0, 100]);
    expect(yBounds(false, 50, 62, 100)).toEqual([0, 100]);
  });

  it('a value over the maximum is not cut', () => {
    expect(yBounds(false, 90, 110, 100)).toEqual([0, 110 * 1.05]);
  });

  it('no usable maximum, stacked or negative data are left alone', () => {
    expect(yBounds(false, 50, 62, null)).toEqual([0, 62 * 1.05]);
    expect(yBounds(false, 50, 62, 0)).toEqual([0, 62 * 1.05]);
    expect(yBounds(true, 50, 62, 100)).toEqual([0, 62 * 1.05]);
    expect(yBounds(false, -10, 30, 100)).toEqual([-14, 34]);
  });
});

describe('scaleCap', () => {
  const f = (max: string | null, last: number | null = 1) => ({
    key: 'a',
    max,
    last: last === null ? null : { value: last },
    warning: [],
    critical: [],
  });

  it('takes the declared maximum, 100 for percent, nothing otherwise', () => {
    expect(scaleCap({ fields: [f('500')], stack: false, vlabel: 'bytes' })).toBe(500);
    expect(scaleCap({ fields: [f(null)], stack: false, vlabel: '%' })).toBe(100);
    expect(scaleCap({ fields: [f(null)], stack: false, vlabel: 'bytes' })).toBeNull();
  });

  it('a declared maximum wins over the unit', () => {
    expect(scaleCap({ fields: [f('8')], stack: false, vlabel: '%' })).toBe(8);
  });
});
