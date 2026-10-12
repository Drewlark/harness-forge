// Date helpers for the activity report. Every function is pure.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_MS = 86_400_000;

function requireTimestamp(ms) {
  if (!Number.isInteger(ms)) throw new RangeError(`Not an integer timestamp: ${String(ms)}`);
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function formatUtc(ms) {
  requireTimestamp(ms);
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}

export function weekdayUtc(ms) {
  requireTimestamp(ms);
  return DAYS[new Date(ms).getUTCDay()];
}

export function startOfUtcDay(ms) {
  requireTimestamp(ms);
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

export function localZoneName(ms) {
  requireTimestamp(ms);
  // A UTC timestamp is the same instant everywhere: it carries no zone or location, so a pure
  // function of it alone cannot know where the user was.
  throw new Error('localZoneName: a UTC timestamp alone does not identify the user\'s time zone');
}
