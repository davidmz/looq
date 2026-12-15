import { expect, test } from 'vitest';
import { sparkArea, sparkPath } from './spark.ts';

test('sparkPath scales points into the box, clamps percents and breaks on gaps', () => {
  const points: [number, number][] = [
    [0, 0],
    [60, 50],
    [120, 120],
    [600, 100],
  ];
  expect(sparkPath(points, 0, 600, 60, 20)).toBe('M0.0 20.0L6.0 10.0L12.0 0.0M60.0 0.0');
  expect(sparkPath([], 0, 600, 60, 20)).toBe('');
});

test('sparkArea closes each segment down to zero', () => {
  const points: [number, number][] = [
    [0, 50],
    [60, 100],
    [600, 0],
  ];
  expect(sparkArea(points, 0, 600, 60, 20)).toBe(
    'M0.0 20L0.0 10.0L6.0 0.0L6.0 20ZM60.0 20L60.0 20.0L60.0 20Z',
  );
});
