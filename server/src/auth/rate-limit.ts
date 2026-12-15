import type { Ctx } from '../app.ts';
import type { Clock } from '../clock.ts';

const WINDOW_MS = 60_000;

/**
 * Failed attempts in the last minute per key (address, account).
 * ponytail: process memory, lost on restart; enough for a single server instance.
 */
export function createRateLimiter(clock: Clock, limitPerMinute: number) {
  const failures = new Map<string, number[]>();

  const recent = (key: string) => {
    const since = clock.now() - WINDOW_MS;
    const list = (failures.get(key) ?? []).filter((t) => t > since);
    if (list.length === 0) failures.delete(key);
    else failures.set(key, list);
    return list;
  };

  return {
    isBlocked: (keys: string[]) => keys.some((k) => recent(k).length >= limitPerMinute),
    fail: (keys: string[]) => {
      // Drop keys nobody asks about any more, or they pile up while addresses are tried.
      if (failures.size > 10_000) for (const k of [...failures.keys()]) recent(k);
      for (const k of keys) failures.set(k, [...recent(k), clock.now()]);
    },
    reset: (key: string) => failures.delete(key),
  };
}

const limiters = new WeakMap<Ctx, ReturnType<typeof createRateLimiter>>();

/**
 * The one limiter of sign-in and password reset (LOOQ_LOGIN_RATE_PER_MIN). Keys are an address
 * and an account seen from an address, never an account alone: anyone could otherwise lock out
 * any account, the administrator included, by failing on purpose.
 */
export function loginLimiter(ctx: Ctx) {
  let limiter = limiters.get(ctx);
  if (!limiter) {
    limiter = createRateLimiter(ctx.clock, ctx.config.loginRatePerMin);
    limiters.set(ctx, limiter);
  }
  return limiter;
}

/** The keys of one attempt by `email` from `ip`. */
export const attemptKeys = (ip: string, email: string) => ({
  address: `ip:${ip}`,
  account: `account:${email}|${ip}`,
});
