/**
 * Errors raised by the tracker for bad input. `code` is a short, stable, machine-readable string
 * (for example `EMPTY_TITLE` or `NOT_FOUND`) that callers can switch on; `message` is for people.
 */
export class TrackerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TrackerError';
    this.code = code;
  }
}

/** Throws a TrackerError. Written as a function so it can be used in expressions. */
export function fail(code, message) {
  throw new TrackerError(code, message);
}

/** True when `err` is a TrackerError (with the given code, if one is given). */
export function isTrackerError(err, code) {
  return err instanceof TrackerError && (code === undefined || err.code === code);
}
