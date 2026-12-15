import { expect, test } from 'vitest';
import type { Group, User } from '../api/types.ts';
import { categoriesToSend, grantable, isWhole, moveGroup, toggle } from './model.ts';

const group = (id: string, position: number, version = 1): Group => ({
  id,
  name: id,
  position,
  hostCount: 0,
  version,
});
const user = (id: number, disabledAt: number | null = null): User => ({
  id,
  email: `${id}@x`,
  name: `u${id}`,
  role: 'user',
  locale: 'ru',
  notifyLevel: 'warning',
  notifyEmail: true,
  disabledAt,
  createdAt: 0,
  version: 1,
});

test('access categories: whole host wins, otherwise a sorted unique list', () => {
  expect(categoriesToSend(true, ['disk'])).toEqual(['*']);
  expect(categoriesToSend(false, ['system', 'disk', 'system'])).toEqual(['disk', 'system']);
  expect(isWhole(['*'])).toBe(true);
  expect(isWhole(['disk'])).toBe(false);
  expect(toggle(['a'], 'b')).toEqual(['a', 'b']);
  expect(toggle(['a', 'b'], 'a')).toEqual(['b']);
});

test('only enabled users without a grant can be added', () => {
  expect(grantable([user(1), user(2), user(3, 99)], [1]).map((u) => u.id)).toEqual([2]);
});

test('moving a group swaps its place with a neighbour', () => {
  const gs = [group('a', 0), group('b', 1), group('c', 2)];
  expect(moveGroup(gs, 'b', -1)).toEqual([
    { id: 'b', position: 0, version: 1 },
    { id: 'a', position: 1, version: 1 },
  ]);
  expect(moveGroup(gs, 'b', 1)).toEqual([
    { id: 'c', position: 1, version: 1 },
    { id: 'b', position: 2, version: 1 },
  ]);
});

test('moving past the ends does nothing; equal positions are told apart', () => {
  const gs = [group('a', 0), group('b', 1)];
  expect(moveGroup(gs, 'a', -1)).toEqual([]);
  expect(moveGroup(gs, 'b', 1)).toEqual([]);
  expect(moveGroup(gs, 'zzz', 1)).toEqual([]);
  // all positions equal (server default): the order is by name, the move still changes something
  const flat = [group('a', 0), group('b', 0), group('c', 0)];
  expect(moveGroup(flat, 'c', -1).map((g) => [g.id, g.position])).toEqual([
    ['c', 1],
    ['b', 2],
  ]);
});
