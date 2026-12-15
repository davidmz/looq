// Turning the API's per-series points into the aligned arrays uPlot draws.
import type { GraphData } from '../api/types.ts';

export type Aligned = {
  xs: number[];
  fields: string[];
  /** Real values per field (average of the bucket), null for a gap. */
  ys: (number | null)[][];
  /** Lowest and highest value of each bucket; equal to ys for raw data. */
  mins: (number | null)[][];
  maxs: (number | null)[][];
};

/** Positions in a point `[ts, min, avg, max]`. */
const MIN = 1;
const AVG = 2;
const MAX = 3;

/**
 * One shared time axis for all fields. A null point (a gap longer than 2 steps) stays null, so
 * the line breaks there instead of bridging the hole.
 */
export function align(graph: GraphData): Aligned {
  const xs = [...new Set(graph.series.flatMap((s) => s.points.map((p) => p[0] as number)))].sort(
    (a, b) => a - b,
  );
  const index = new Map(xs.map((x, i) => [x, i]));
  const column = (at: number) =>
    graph.series.map((s) => {
      const col: (number | null)[] = new Array(xs.length).fill(null);
      for (const p of s.points) col[index.get(p[0] as number) as number] = p[at] ?? null;
      return col;
    });
  return {
    xs,
    fields: graph.series.map((s) => s.field),
    ys: column(AVG),
    mins: column(MIN),
    maxs: column(MAX),
  };
}

/**
 * Cumulative sums for a stacked area chart: each field sits on top of the ones before it. A gap
 * stays a gap in its own layer; layers above it treat the missing value as zero.
 */
export function stack(ys: (number | null)[][]): (number | null)[][] {
  const sums: number[] = [];
  return ys.map((col) =>
    col.map((v, i) => {
      if (v === null) return null;
      sums[i] = (sums[i] ?? 0) + v;
      return sums[i] as number;
    }),
  );
}

/** Index of the last non-null value, or -1. */
export function lastIndex(col: (number | null)[]): number {
  for (let i = col.length - 1; i >= 0; i--) if (col[i] !== null) return i;
  return -1;
}

/** Colors that stay apart for color-blind eyes (Okabe-Ito), by field position. Gray is not here: it is free room's. */
export const SERIES_COLORS = [
  '#0072b2',
  '#e69f00',
  '#009e73',
  '#d55e00',
  '#cc79a7',
  '#56b4e9',
  '#c9b800',
];
export const seriesColor = (i: number) => SERIES_COLORS[i % SERIES_COLORS.length] as string;

/** Free room (idle CPU, available memory, free disk) is background, not a signal. */
export const FREE_KEYS = ['idle', 'free', 'available'];
/** Free room is filled half-transparent: a background, not a signal. */
export const FREE_FILL_ALPHA = '40';
/** The neutral gray of free room; no other field gets it. */
export const FREE_COLOR = '#868e96';

/**
 * Colors of a graph's fields, in the order of `keys`. Fields get the palette by position, a free-room
 * field (idle, free, available) gets its gray and does not take a place in the palette. Declared fields are passed (not drawn ones), so colors do not shift
 * when a series is absent.
 */
export function fieldColors(keys: string[]): string[] {
  let n = 0;
  return keys.map((k) => (FREE_KEYS.includes(k) ? FREE_COLOR : seriesColor(n++)));
}

/** The fill of a stacked layer: opaque, but free room is a faint background. */
export const fillColor = (key: string, color: string) =>
  FREE_KEYS.includes(key) ? `${color}${FREE_FILL_ALPHA}` : color;

/** A legend swatch: the same fill as on the graph, free room with a solid outline. */
export const swatchStyle = (key: string, color: string) => ({
  width: 12,
  height: 12,
  borderRadius: 3,
  flex: 'none' as const,
  boxSizing: 'border-box' as const,
  background: fillColor(key, color),
  border: FREE_KEYS.includes(key) ? `1px solid ${color}` : undefined,
});

/** Whether any bucket has a spread between its lowest and highest value (rolled-up data). */
export function hasSpread(a: Aligned): boolean {
  return a.mins.some((col, i) =>
    col.some((v, j) => v !== null && v !== (a.maxs[i] as (number | null)[])[j]),
  );
}

/** The time of the freshest value shown in the legend, null without data. */
export function lastMoment(xs: number[], lastIdx: number[]): number | null {
  const idx = Math.max(-1, ...lastIdx);
  return idx >= 0 ? (xs[idx] as number) : null;
}
