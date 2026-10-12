// Calendar dates are plain 'YYYY-MM-DD' strings everywhere in the library code.
// All arithmetic is done in UTC so the local time zone can never shift a date by a day.

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Milliseconds since the epoch for a 'YYYY-MM-DD' string; throws on anything else. */
export function parseDate(s) {
  const m = typeof s === 'string' ? ISO_DATE.exec(s) : null;
  if (!m) throw new Error(`invalid date: ${s}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    throw new Error(`invalid date: ${s}`);
  }
  return t;
}

export function isValidDate(s) {
  try {
    parseDate(s);
    return true;
  } catch {
    return false;
  }
}

/** 'YYYY-MM-DD' for a millisecond timestamp. */
export function formatDate(t) {
  return new Date(t).toISOString().slice(0, 10);
}

/** The date `n` days after `s` (n may be negative). */
export function addDays(s, n) {
  return formatDate(parseDate(s) + n * DAY_MS);
}

/** Whole days from `a` to `b`: positive when `b` is later. */
export function diffDays(a, b) {
  return Math.round((parseDate(b) - parseDate(a)) / DAY_MS);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(s) {
  return new Date(parseDate(s)).getUTCDay();
}

export function weekdayName(s) {
  return WEEKDAYS[weekday(s)];
}

export function isWeekend(s) {
  const d = weekday(s);
  return d === 0 || d === 6;
}

export function compareDates(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function maxDate(...dates) {
  return dates.reduce((best, d) => (compareDates(d, best) > 0 ? d : best));
}
