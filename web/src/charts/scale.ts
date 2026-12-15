import { type MaxField, maxValue } from './thresholds.ts';

/** From this share of its capacity on, a graph with a known maximum is drawn up to that maximum. */
export const FILL_SHARE = 0.2;

/**
 * The y range of a chart for the data extremes. Values that are never negative start at zero (an
 * all-zero graph gets 0..1); graphs with negative values autoscale with a margin so a flat line
 * is not glued to the edge. `cap` is the maximum the plugin declares (the size of the disk): once
 * the data passes FILL_SHARE of it the scale runs up to the cap, so that fullness reads at a
 * glance; a graph that is meant to stay small keeps its own scale.
 */
export function yBounds(
  stacked: boolean,
  min: number | null,
  max: number | null,
  cap: number | null = null,
): [number, number] {
  if (min === null || max === null) return [0, 1];
  if (!stacked && min >= 0 && cap !== null && cap > 0 && max >= cap * FILL_SHARE) {
    return [0, Math.max(cap, max * 1.05)];
  }
  if (stacked || min >= 0) return [0, max > 0 ? max * 1.05 : 1];
  const pad = (max - min) * 0.1 || Math.abs(max) * 0.1 || 1;
  return [min - pad, max + pad];
}

/**
 * What the scale may stretch to: the largest maximum the fields declare now, else 100 for a graph
 * in percent, else nothing.
 */
export function scaleCap(info: { fields: MaxField[]; stack: boolean; vlabel: string }) {
  const known = info.fields
    .map((f) => maxValue(f, info.fields, info.stack))
    .filter((c): c is number => c !== null);
  if (known.length > 0) return Math.max(...known);
  return info.vlabel.trim() === '%' ? 100 : null;
}
