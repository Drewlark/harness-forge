// Calendar helpers for ISO "YYYY-MM-DD" date strings.
// All arithmetic is done on UTC day numbers, so the local TZ never matters.

const DAY_MS = 24 * 60 * 60 * 1000;
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y, m) {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** Days since 1970-01-01 (UTC) for a validated ISO date. */
function toDay(iso) {
  const m = typeof iso === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new TypeError(`invalid date string: ${iso}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) throw new RangeError(`no such date: ${iso}`);
  const date = new Date(0);
  date.setUTCFullYear(y, mo - 1, d);
  return Math.round(date.getTime() / DAY_MS);
}

function fromDay(day) {
  const date = new Date(day * DAY_MS);
  const y = date.getUTCFullYear();
  const mo = date.getUTCMonth() + 1;
  const d = date.getUTCDate();
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// 1970-01-01 was a Thursday (index 4).
const weekday = (day) => (((day + 4) % 7) + 7) % 7;

/** Number of days from a to b (negative if b is before a). */
export function daysBetween(a, b) {
  return toDay(b) - toDay(a);
}

/** The date n days after iso (n may be negative). */
export function addDays(iso, n) {
  return fromDay(toDay(iso) + n);
}

/** "Monday" ... "Sunday". */
export function weekdayName(iso) {
  return NAMES[weekday(toDay(iso))];
}

/** Count of Mon-Fri dates d with a < d <= b (0 if b <= a). */
export function businessDaysBetween(a, b) {
  const start = toDay(a);
  const end = toDay(b);
  let count = 0;
  for (let day = start + 1; day <= end; day++) {
    const w = weekday(day);
    if (w !== 0 && w !== 6) count++;
  }
  return count;
}
