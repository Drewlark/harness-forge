// Late fines, in cents.
import { diffDays } from './dates.mjs';

/** Fine per late day, by item kind. */
export const RATES = { book: 25, dvd: 100, magazine: 10 };

/** The most one loan can be fined, by item kind. */
export const CAPS = { book: 1000, dvd: 2000, magazine: 500 };

/** Returns up to this many days late are not fined. */
export const GRACE_DAYS = 2;

/** Days between the due date and the return date; 0 when returned on time or early. */
export function daysLate(due, returned) {
  return Math.max(0, diffDays(due, returned));
}

/** The fine for an item of `kind` that was due on `due` and came back on `returned`. */
export function computeFine(kind, due, returned) {
  if (!Object.hasOwn(RATES, kind)) throw new Error(`unknown kind: ${kind}`);
  const late = daysLate(due, returned);
  if (late <= GRACE_DAYS) return 0;
  return Math.min(late * RATES[kind], CAPS[kind]);
}

/** What a loan still running would owe if it came back on `asOf` (for reports). */
export function projectedFine(kind, due, asOf) {
  return computeFine(kind, due, asOf);
}
