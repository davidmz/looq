import { expect, test } from 'vitest';
import {
  atNow,
  fromLocalInput,
  MAX_SPAN,
  parseRange,
  shift,
  toLocalInput,
  zoomIn,
  zoomOut,
} from './range.ts';

const NOW = 1_800_000_000;
const q = (s: string) => new URLSearchParams(s);

test('a preset ends now, a valid from/to pair is a fixed custom range', () => {
  expect(parseRange(q('p=day'), NOW)).toEqual({
    range: { from: NOW - 86_400, to: NOW },
    custom: false,
    period: 'day',
  });
  expect(parseRange(q('from=1000&to=5000&p=week'), NOW)).toEqual({
    range: { from: 1000, to: 5000 },
    custom: true,
    period: 'week',
  });
});

test('a broken custom range falls back to the preset', () => {
  for (const bad of ['from=5000&to=1000', 'from=1000', 'from=a&to=b', 'from=100&to=110']) {
    expect(parseRange(q(bad), NOW).custom).toBe(false);
  }
});

test('zoom in halves around the middle, zoom out doubles, both keep sane limits', () => {
  expect(zoomIn({ from: 1000, to: 5000 })).toEqual({ from: 2000, to: 4000 });
  expect(zoomIn({ from: 1000, to: 1060 })).toEqual({ from: 1000, to: 1060 });
  expect(zoomOut({ from: 2000, to: 4000 }, NOW)).toEqual({ from: 1000, to: 5000 });
  const huge = zoomOut({ from: NOW - MAX_SPAN, to: NOW }, NOW);
  expect(huge.to - huge.from).toBe(MAX_SPAN);
});

test('zoom out near the present does not run past it', () => {
  const r = zoomOut({ from: NOW - 1000, to: NOW }, NOW);
  expect(r.to).toBe(NOW);
  expect(r.to - r.from).toBe(2000);
});

test('shift moves by half a window and stops at the present', () => {
  expect(shift({ from: 1000, to: 5000 }, -1, NOW)).toEqual({ from: -1000, to: 3000 });
  expect(shift({ from: NOW - 4000, to: NOW - 1000 }, 1, NOW)).toEqual({
    from: NOW - 3000,
    to: NOW,
  });
  expect(atNow({ from: 0, to: NOW }, NOW)).toBe(true);
  expect(atNow({ from: 0, to: NOW - 100 }, NOW)).toBe(false);
});

test('local input values round-trip', () => {
  const sec = 1_793_779_560;
  expect(fromLocalInput(toLocalInput(sec))).toBe(sec - (sec % 60));
  expect(fromLocalInput('')).toBeNull();
  expect(toLocalInput(sec)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
});
