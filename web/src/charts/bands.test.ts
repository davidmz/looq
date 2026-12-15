import { expect, test } from 'vitest';
import { buildBands } from './bands.ts';

const a = (field: string, state: string, from: number, to: number | null) => ({
  field,
  state,
  from,
  to,
});

test('intervals are clipped to the range and an open one lasts until now', () => {
  const bands = buildBands(
    [a('x', 'warning', 50, 150), a('y', 'critical', 400, null)],
    100,
    500,
    450,
  );
  expect(bands).toEqual([
    { from: 100, to: 150, state: 'warning' },
    { from: 400, to: 450, state: 'critical' },
  ]);
});

test('overlapping fields: the worse state wins, equal neighbours merge', () => {
  const bands = buildBands(
    [a('x', 'warning', 100, 300), a('y', 'critical', 200, 250), a('z', 'warning', 300, 400)],
    0,
    1000,
    1000,
  );
  expect(bands).toEqual([
    { from: 100, to: 200, state: 'warning' },
    { from: 200, to: 250, state: 'critical' },
    { from: 250, to: 400, state: 'warning' },
  ]);
});

test('other states, empty and out-of-range intervals draw nothing', () => {
  expect(
    buildBands(
      [
        a('x', 'unknown', 100, 200),
        a('y', 'ok', 100, 200),
        a('z', 'critical', 0, 50),
        a('w', 'warning', 150, 150),
      ],
      100,
      200,
      200,
    ),
  ).toEqual([]);
  expect(buildBands([], 0, 10, 10)).toEqual([]);
});
