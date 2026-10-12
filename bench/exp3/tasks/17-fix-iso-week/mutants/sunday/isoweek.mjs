const DAY = 86_400_000;

function toUtc(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`invalid date: ${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function fromUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** ISO day of the week: Monday is 1, Sunday is 7. */
function isoDay(ms) {
  return new Date(ms).getUTCDay() || 7;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function weeksInYear(year) {
  const jan1 = isoDay(Date.UTC(year, 0, 1));
  return jan1 === 4 || (jan1 === 3 && isLeapYear(year)) ? 53 : 52;
}

/** The Monday of week 1: the week containing January 4. */
function firstMonday(year) {
  const jan4 = Date.UTC(year, 0, 4);
  return jan4 - (isoDay(jan4) - 1) * DAY;
}

export function isoWeek(date) {
  const ms = toUtc(date);
  const year = new Date(ms).getUTCFullYear();
  const dayOfYear = Math.round((ms - Date.UTC(year, 0, 1)) / DAY) + 1;
  const week = Math.floor((dayOfYear - new Date(ms).getUTCDay() + 10) / 7);
  if (week < 1) return { year: year - 1, week: weeksInYear(year - 1) };
  if (week > weeksInYear(year)) return { year: year + 1, week: 1 };
  return { year, week };
}

export function weekStart(year, week) {
  if (!Number.isInteger(week) || week < 1 || week > weeksInYear(year)) {
    throw new RangeError(`week ${week} is out of range for ${year}`);
  }
  return fromUtc(firstMonday(year) + (week - 1) * 7 * DAY);
}

export function formatWeek(date) {
  const { year, week } = isoWeek(date);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export function parseWeek(text) {
  const m = /^(\d{4})-W(\d{2})$/.exec(text);
  if (!m) throw new RangeError(`invalid ISO week: ${text}`);
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > weeksInYear(year)) throw new RangeError(`week ${week} is out of range for ${year}`);
  return { year, week };
}
