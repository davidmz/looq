// The line of a mini chart: percents over a time window as SVG paths.

/** Bucket width of /hosts/sparks, seconds; a longer pause between points breaks the line. */
export const SPARK_STEP = 60;

type Xy = [string, string];

/**
 * [ts, percent] points (number[][]: openapi-fetch widens the tuples) placed in a w × h box
 * spanning from..to, values clamped to 0..100, split into segments at gaps of more than two buckets.
 */
function segments(points: number[][], from: number, to: number, w: number, h: number): Xy[][] {
  const x = (t: number) => (((t - from) / (to - from)) * w).toFixed(1);
  const y = (v: number) => (h - (Math.min(100, Math.max(0, v)) / 100) * h).toFixed(1);
  const out: Xy[][] = [];
  let prev = Number.NEGATIVE_INFINITY;
  for (const [t = 0, v = 0] of points) {
    if (t - prev > 2 * SPARK_STEP) out.push([]);
    out[out.length - 1]?.push([x(t), y(v)]);
    prev = t;
  }
  return out;
}

/** The line. */
export function sparkPath(points: number[][], from: number, to: number, w: number, h: number) {
  return segments(points, from, to, w, h)
    .map((s) => s.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(''))
    .join('');
}

/** The area under the line down to zero: the level reads at a glance. */
export function sparkArea(points: number[][], from: number, to: number, w: number, h: number) {
  return segments(points, from, to, w, h)
    .map(
      (s) => `M${s[0]?.[0]} ${h}${s.map(([x, y]) => `L${x} ${y}`).join('')}L${s.at(-1)?.[0]} ${h}Z`,
    )
    .join('');
}
