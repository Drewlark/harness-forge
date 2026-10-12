/**
 * Clocks. A clock is a function returning the current time as an ISO 8601 string in UTC
 * (`2026-01-01T00:00:00.000Z`). The store asks its clock for every timestamp it writes, so tests
 * can use a manual clock and get deterministic output.
 */
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export function systemClock() {
  return () => new Date().toISOString();
}

/** A clock that only moves when told to. */
export function manualClock(start = '2026-01-01T00:00:00.000Z') {
  let t = Date.parse(start);
  if (Number.isNaN(t)) throw new RangeError(`bad start time: ${start}`);
  const clock = () => new Date(t).toISOString();
  clock.advance = (ms) => {
    t += ms;
    return clock();
  };
  clock.set = (iso) => {
    const next = Date.parse(iso);
    if (Number.isNaN(next)) throw new RangeError(`bad time: ${iso}`);
    t = next;
    return clock();
  };
  return clock;
}

/** The UTC calendar date (`YYYY-MM-DD`) of an ISO timestamp. */
export function utcDate(iso) {
  return new Date(iso).toISOString().slice(0, 10);
}
