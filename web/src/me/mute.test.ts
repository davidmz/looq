import { describe, expect, it, test } from 'vitest';
import { activeMute, muteScope, muteUntil, untilText } from './mute.ts';

test('an hour and a day end in the future, forever has no end', () => {
  expect(muteUntil('hour', 1000)).toBe(4600);
  expect(muteUntil('day', 1000)).toBe(87_400);
  expect(muteUntil('forever', 1000)).toBeNull();
});

test('a mute of the whole host has no scope, a series is graph.field', () => {
  expect(muteScope({ graph: null, field: null })).toBeNull();
  expect(muteScope({ graph: 'disk_root', field: 'used' })).toBe('disk_root.used');
  expect(muteScope({ graph: 'disk_root', field: null })).toBe('disk_root');
});

describe('activeMute', () => {
  const m = (host: string, until: number | null, graph: string | null = null, field = graph) => ({
    id: 1,
    host,
    graph,
    field: graph ? (field ?? 'used') : null,
    until,
  });

  it('finds the mute of the host itself, not of one of its fields', () => {
    const list = [m('h1', null, 'disk', 'used'), m('h2', 500)];
    expect(activeMute(list, 'h1', 100)).toBeUndefined();
    expect(activeMute(list, 'h2', 100)).toBe(list[1]);
  });

  it('finds the mute of one field', () => {
    const list = [m('h1', 500, 'disk', 'used')];
    expect(activeMute(list, 'h1', 100, 'disk', 'used')).toBe(list[0]);
    expect(activeMute(list, 'h1', 100, 'disk', 'free')).toBeUndefined();
  });

  it('a mute that has ended does not count, one until cancelled always does', () => {
    expect(activeMute([m('h1', 100)], 'h1', 100)).toBeUndefined();
    expect(activeMute([m('h1', 99)], 'h1', 100)).toBeUndefined();
    expect(activeMute([m('h1', null)], 'h1', 1e12)).toBeDefined();
  });
});

describe('untilText', () => {
  const at = (h: number, d = 5) => new Date(2026, 10, d, h, 0, 0).getTime() / 1000;

  it('today shows the time only, another day adds the date', () => {
    expect(untilText(at(17), at(9), 'en-GB')).toBe('17:00');
    expect(untilText(at(17, 6), at(9), 'en-GB')).toMatch(/6 Nov/);
  });
});
