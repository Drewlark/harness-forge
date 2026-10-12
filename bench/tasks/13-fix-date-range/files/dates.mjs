// Calendar helpers for ISO "YYYY-MM-DD" date strings.

const DAY_MS = 24 * 60 * 60 * 1000;
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isLeap(y) {
  return y % 4 === 0 && y % 100 !== 0;
}

function daysInMonth(y, m) {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

function toDate(iso) {
  const m = typeof iso === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new TypeError(`invalid date string: ${iso}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) throw new RangeError(`no such date: ${iso}`);
  return new Date(y, mo - 1, d);
}

function toISO(date) {
  return date.toISOString().slice(0, 10);
}

/** Number of days from a to b (negative if b is before a). */
export function daysBetween(a, b) {
  return Math.floor((toDate(b) - toDate(a)) / DAY_MS);
}

/** The date n days after iso (n may be negative). */
export function addDays(iso, n) {
  const d = toDate(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

/** "Monday" ... "Sunday". */
export function weekdayName(iso) {
  return NAMES[toDate(iso).getDay()];
}

/** Count of Mon-Fri dates d with a < d <= b (0 if b <= a). */
export function businessDaysBetween(a, b) {
  const end = toDate(b);
  let count = 0;
  for (const d = toDate(a); d <= end; d.setDate(d.getDate() + 1)) {
    const w = d.getDay();
    if (w !== 0 && w !== 6) count++;
  }
  return count;
}
