// Late fines, in cents.
import { diffDays } from './dates.mjs';

/** Fine per late day, by item kind. */
export const RATES = { book: 25, dvd: 100, magazine: 10 };

/** Days between the due date and the return date; 0 when returned on time or early. */
export function daysLate(due, returned) {
  return Math.max(0, diffDays(due, returned));
}

/** The fine for an item of `kind` that was due on `due` and came back on `returned`. */
export function computeFine(kind, due, returned) {
  if (!Object.hasOwn(RATES, kind)) throw new Error(`unknown kind: ${kind}`);
  return daysLate(due, returned) * RATES[kind];
}

/** What a loan still running would owe if it came back on `asOf` (for reports). */
export function projectedFine(kind, due, asOf) {
  return computeFine(kind, due, asOf);
}
