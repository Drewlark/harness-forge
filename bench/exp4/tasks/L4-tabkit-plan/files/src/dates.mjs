// Helpers for 'YYYY-MM-DD' date strings (calendar dates, no time zone).

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Parses a 'YYYY-MM-DD' string that names a real calendar date.
 * @param {string} text The date.
 * @returns {{year: number, month: number, day: number}} Its parts.
 */
export function parseDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
  if (!m) throw new Error(`invalid date: ${text}`);
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) throw new Error(`invalid date: ${text}`);
  return { year, month, day };
}

function toMs(text) {
  const { year, month, day } = parseDate(text);
  return Date.UTC(year, month - 1, day);
}

function fromMs(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Number of days from one date to another (negative when `to` is earlier).
 * @param {string} from The start date.
 * @param {string} to The end date.
 * @returns {number} Whole days.
 */
export function daysBetween(from, to) {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS);
}

/**
 * The date a number of days later (or earlier, for negative n).
 * @param {string} date The date.
 * @param {number} n Days to add (an integer).
 * @returns {string} The new date.
 */
export function addDays(date, n) {
  if (!Number.isInteger(n)) throw new RangeError('days must be an integer');
  return fromMs(toMs(date) + n * DAY_MS);
}

/**
 * Three-letter English weekday of a date ('Mon' ... 'Sun').
 * @param {string} date The date.
 * @returns {string} The weekday.
 */
export function weekday(date) {
  return WEEKDAYS[new Date(toMs(date)).getUTCDay()];
}
