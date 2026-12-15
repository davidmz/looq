// Pure helpers of the users, groups and access screens.
import type { Group, User } from '../api/types.ts';

export const WHOLE = '*';

/** `['*']` for the whole host, otherwise the chosen categories (sorted, no duplicates). */
export function categoriesToSend(whole: boolean, selected: string[]): string[] {
  return whole ? [WHOLE] : [...new Set(selected)].sort();
}

export const isWhole = (categories: string[]) => categories.includes(WHOLE);

export function toggle(selected: string[], key: string): string[] {
  return selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key];
}

/** Users that do not have a grant yet, for the "add a user" picker; disabled ones are left out. */
export function grantable(users: User[], grantedIds: number[]): User[] {
  const taken = new Set(grantedIds);
  return users.filter((u) => u.disabledAt === null && !taken.has(u.id));
}

/**
 * The position updates that move a group one place up or down. Positions are reassigned by place
 * in the new order, so equal or gapped positions on the server cannot make the move a no-op.
 * Only groups whose position changes are returned.
 */
export function moveGroup(
  groups: Group[],
  id: string,
  direction: -1 | 1,
): { id: string; position: number; version: number }[] {
  const order = [...groups].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const from = order.findIndex((g) => g.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= order.length) return [];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved as Group);
  return order
    .map((g, position) => ({ id: g.id, position, version: g.version, was: g.position }))
    .filter((g) => g.position !== g.was)
    .map(({ id, position, version }) => ({ id, position, version }));
}
