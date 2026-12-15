/** Time source. Code reads time only from here so tests can move it. Milliseconds. */
export type Clock = { now(): number };

export const systemClock: Clock = { now: () => Date.now() };

/** Unix seconds, the unit stored in the database (SERVER.md §1). */
export const nowSec = (clock: Clock) => Math.floor(clock.now() / 1000);
