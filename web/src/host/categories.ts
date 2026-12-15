const FIRST = ['system', 'disk', 'network'];

/** `system`, `disk`, `network` first in that order, the rest alphabetically. */
export function sortCategories<T extends { key: string }>(categories: T[]): T[] {
  const rank = (key: string) => {
    const i = FIRST.indexOf(key);
    return i === -1 ? FIRST.length : i;
  };
  return [...categories].sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
}
