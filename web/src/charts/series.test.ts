import { expect, test } from 'vitest';
import { align, hasSpread, lastIndex, SERIES_COLORS, seriesColor, stack } from './series.ts';

const graph = (series: { field: string; points: (number | null)[][] }[]) => ({
  key: 'g',
  step: 10,
  series,
  alerts: [],
});

test('align: shared sorted time axis, average values, gaps stay null', () => {
  const a = align(
    graph([
      {
        field: 'user',
        points: [
          [10, 1, 2, 3],
          [20, null, null, null],
          [30, 4, 5, 6],
        ],
      },
      {
        field: 'sys',
        points: [
          [30, 1, 1, 1],
          [20, 2, 2, 2],
        ],
      },
    ]),
  );
  expect(a.xs).toEqual([10, 20, 30]);
  expect(a.fields).toEqual(['user', 'sys']);
  expect(a.ys).toEqual([
    [2, null, 5],
    [null, 2, 1],
  ]);
});

test('align: no series, no points', () => {
  expect(align(graph([]))).toMatchObject({ xs: [], fields: [], ys: [] });
  expect(align(graph([{ field: 'a', points: [] }])).ys).toEqual([[]]);
});

test('stack: each layer sits on the previous; a gap breaks only its own layer', () => {
  expect(
    stack([
      [1, null, 3],
      [10, 20, null],
      [100, 200, 300],
    ]),
  ).toEqual([
    [1, null, 3],
    [11, 20, null],
    [111, 220, 303],
  ]);
});

test('lastIndex finds the freshest value, and none', () => {
  expect(lastIndex([1, 2, null, null])).toBe(1);
  expect(lastIndex([null, null])).toBe(-1);
  expect(lastIndex([])).toBe(-1);
});

test('colors repeat after the palette ends', () => {
  expect(seriesColor(0)).toBe(seriesColor(SERIES_COLORS.length));
  expect(seriesColor(0)).not.toBe(seriesColor(1));
});

test('min and max columns follow the average; spread is detected only for rolled-up data', () => {
  const rolled = align(
    graph([
      {
        field: 'a',
        points: [
          [10, 1, 2, 3],
          [20, null, null, null],
        ],
      },
    ]),
  );
  expect(rolled.mins).toEqual([[1, null]]);
  expect(rolled.maxs).toEqual([[3, null]]);
  expect(hasSpread(rolled)).toBe(true);
  expect(hasSpread(align(graph([{ field: 'a', points: [[10, 2, 2, 2]] }])))).toBe(false);
});

test('free room is gray, takes no place in the palette, and nothing else is gray', async () => {
  const { fieldColors, FREE_COLOR } = await import('./series.ts');
  // no free field: colors by position, as before
  expect(fieldColors(['a', 'b', 'c'])).toEqual([seriesColor(0), seriesColor(1), seriesColor(2)]);
  // with idle: its own color for it, nobody else gets it, the rest keep their order
  const cpu = fieldColors(['user', 'system', 'idle']);
  expect(cpu[2]).toBe(FREE_COLOR);
  expect(cpu.filter((c) => c === FREE_COLOR)).toHaveLength(1);
  expect(cpu[0]).not.toBe(cpu[1]);
  for (const k of ['free', 'available']) expect(fieldColors(['used', k])[1]).toBe(FREE_COLOR);
  // the palette never holds the free gray, and free fields leave no gap in it
  expect(SERIES_COLORS).not.toContain(FREE_COLOR);
  expect(fieldColors(['user', 'system', 'idle'])).toEqual([
    seriesColor(0),
    seriesColor(1),
    FREE_COLOR,
  ]);
  // many fields never reuse it for a non-free one
  const many = fieldColors([...Array.from({ length: 20 }, (_, i) => `f${i}`), 'idle']);
  expect(many.slice(0, 20)).not.toContain(FREE_COLOR);
});

test('free room is filled faintly and its swatch has a solid outline; others are solid', async () => {
  const { fillColor, swatchStyle, FREE_COLOR } = await import('./series.ts');
  expect(fillColor('used', '#123456')).toBe('#123456');
  expect(fillColor('idle', FREE_COLOR)).toMatch(/^#868e96[0-9a-f]{2}$/);
  expect(swatchStyle('used', '#123456')).toMatchObject({
    background: '#123456',
    border: undefined,
  });
  const free = swatchStyle('free', FREE_COLOR);
  expect(free.background).toBe(fillColor('free', FREE_COLOR));
  expect(free.border).toBe(`1px solid ${FREE_COLOR}`);
});

test('the legend moment is the time of the freshest value shown', async () => {
  const { lastMoment } = await import('./series.ts');
  expect(lastMoment([10, 20, 30], [1, 2])).toBe(30);
  expect(lastMoment([10, 20, 30], [-1, -1])).toBeNull();
  expect(lastMoment([], [])).toBeNull();
});
