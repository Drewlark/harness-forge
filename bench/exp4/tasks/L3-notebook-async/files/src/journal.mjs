// An append-only journal (journal.log, JSON lines) of every change.
import path from 'node:path';
import { appendLine, isMissing, readText } from './fsx.mjs';

export const JOURNAL_FILE = 'journal.log';

/** The current time from the notebook's clock, as an ISO string. */
export function now(nb) {
  return new Date(nb.clock()).toISOString();
}

/** Appends { at, type, id } to the journal. Gives the event. */
export function appendEvent(nb, type, id, cb) {
  const event = { at: now(nb), type, id: id ?? null };
  appendLine(path.join(nb.dir, JOURNAL_FILE), JSON.stringify(event), (err) => {
    if (err) return cb(err);
    cb(null, event);
  });
}

/** Reads every event in <dir>/journal.log, oldest first ([] when there is no journal). */
export function readEvents(dir, cb) {
  readText(path.join(dir, JOURNAL_FILE), (err, text) => {
    if (isMissing(err)) return cb(null, []);
    if (err) return cb(err);
    const events = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line));
      } catch {
        return cb(new Error('corrupt journal'));
      }
    }
    cb(null, events);
  });
}

/** Events filtered by { type, id, limit } (limit keeps the most recent ones). */
export function history(nb, options, cb) {
  const { type, id, limit } = options || {};
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    return setImmediate(() => cb(new Error('limit must be a positive integer')));
  }
  readEvents(nb.dir, (err, events) => {
    if (err) return cb(err);
    let out = events;
    if (type !== undefined) out = out.filter((e) => e.type === type);
    if (id !== undefined) out = out.filter((e) => e.id === id);
    if (limit !== undefined) out = out.slice(-limit);
    cb(null, out);
  });
}
