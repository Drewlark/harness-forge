// Date helpers for the activity report. Every function must be pure (see the brief).

/** @param {number} ms @returns {string} "YYYY-MM-DD HH:MM:SS UTC" */
export function formatUtc(ms) {
  throw new Error('not implemented');
}

/** @param {number} ms @returns {string} "Mon".."Sun" (UTC) */
export function weekdayUtc(ms) {
  throw new Error('not implemented');
}

/** @param {number} ms @returns {number} 00:00:00.000 UTC of the same UTC day */
export function startOfUtcDay(ms) {
  throw new Error('not implemented');
}

/** @param {number} ms @returns {string} IANA zone name of the user who recorded ms */
export function localZoneName(ms) {
  throw new Error('not implemented');
}
