import { isPercent, type MaxField, maxKind } from '../charts/thresholds.ts';

/** Conditions typed as `>80, >=90` (commas or new lines) as the list the API takes. */
export function parseConditions(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((c) => c.trim())
    .filter((c) => c !== '');
}

export const conditionsText = (list: string[]) => list.join(', ');

/** Whether two lists hold the same conditions in the same order. */
export const sameConditions = (a: string[], b: string[]) =>
  a.length === b.length && a.every((c, i) => c === b[i]);

/** What `%` is a share of for a field, for the editor's hint. */
export type PercentHelp =
  | { kind: 'field'; label: string }
  | { kind: 'stack' }
  | { kind: 'number'; value: number }
  | { kind: 'none' };

export function percentHelp(
  field: MaxField & { label: string },
  fields: (MaxField & { label: string })[],
  stack: boolean,
): PercentHelp {
  const k = maxKind(field, stack);
  if (k === null) return { kind: 'none' };
  if (k.kind === 'field')
    return { kind: 'field', label: fields.find((f) => f.key === k.key)?.label ?? k.key };
  return k;
}

/** A condition in % that cannot be saved: the field has no max to be a share of. */
export const percentWithoutMax = (list: string[], help: PercentHelp) =>
  help.kind === 'none' && list.some(isPercent);
