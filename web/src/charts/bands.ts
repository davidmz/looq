// Alert bands drawn behind a chart from the intervals the server returns.
import type { GraphData } from '../api/types.ts';

export type BandState = 'warning' | 'critical';
export type Band = { from: number; to: number; state: BandState };

const RANK: Record<BandState, number> = { warning: 1, critical: 2 };
const isBandState = (s: string): s is BandState => s === 'warning' || s === 'critical';

/**
 * Non-overlapping bands for the range [from, to]. Intervals are clipped to the range, an open one
 * (`to: null`) lasts until `now`; where fields overlap, the worse state wins. Only warning and
 * critical are drawn (an unknown series is not an alert).
 */
export function buildBands(
  alerts: GraphData['alerts'],
  from: number,
  to: number,
  now: number,
): Band[] {
  const items = alerts
    .filter((a) => isBandState(a.state))
    .map((a) => ({
      from: Math.max(a.from, from),
      to: Math.min(a.to ?? now, to),
      state: a.state as BandState,
    }))
    .filter((a) => a.to > a.from);
  // sweep over every boundary: each elementary segment takes the worst state covering it
  const cuts = [...new Set(items.flatMap((a) => [a.from, a.to]))].sort((a, b) => a - b);
  const out: Band[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i] as number, cuts[i + 1] as number];
    let worst: BandState | null = null;
    for (const it of items) {
      if (it.from <= a && it.to >= b && (worst === null || RANK[it.state] > RANK[worst])) {
        worst = it.state;
      }
    }
    if (worst === null) continue;
    const last = out.at(-1);
    if (last && last.to === a && last.state === worst) last.to = b;
    else out.push({ from: a, to: b, state: worst });
  }
  return out;
}
