// Periods of the picker. The server chooses the resolution from the range (ARCHITECTURE §6.5).
export const PERIODS = ['h3', 'day', 'week', 'month', 'year'] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = 'h3';

const SECONDS: Record<Period, number> = {
  h3: 3 * 3600,
  day: 86_400,
  week: 7 * 86_400,
  month: 30 * 86_400,
  year: 365 * 86_400,
};

export const isPeriod = (v: string | null): v is Period => PERIODS.includes(v as Period);

/** A period from the address, the default for anything unknown. */
export const parsePeriod = (v: string | null): Period => (isPeriod(v) ? v : DEFAULT_PERIOD);

/** The window that ends now, in unix seconds. */
export function periodRange(period: Period, nowSec: number): { from: number; to: number } {
  return { from: nowSec - SECONDS[period], to: nowSec };
}
