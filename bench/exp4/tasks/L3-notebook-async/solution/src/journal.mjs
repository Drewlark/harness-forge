// An append-only journal (journal.log, JSON lines) of every change.
import path from 'node:path';
import { appendLine, isMissing, readText } from './fsx.mjs';

export const JOURNAL_FILE = 'journal.log';

/** The current time from the notebook's clock, as an ISO string. */
export function now(nb) {
  return new Date(nb.clock()).toISOString();
}

/** Appends { at, type, id } to the journal. Resolves to the event. */
export async function appendEvent(nb, type, id) {
  const event = { at: now(nb), type, id: id ?? null };
  await appendLine(path.join(nb.dir, JOURNAL_FILE), JSON.stringify(event));
  return event;
}

/** Reads every event in <dir>/journal.log, oldest first ([] when there is no journal). */
export async function readEvents(dir) {
  let text;
  try {
    text = await readText(path.join(dir, JOURNAL_FILE));
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
  const events = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      throw new Error('corrupt journal');
    }
  }
  return events;
}

/** Events filtered by { type, id, limit } (limit keeps the most recent ones). */
export async function history(nb, options) {
  const { type, id, limit } = options || {};
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error('limit must be a positive integer');
  let out = await readEvents(nb.dir);
  if (type !== undefined) out = out.filter((e) => e.type === type);
  if (id !== undefined) out = out.filter((e) => e.id === id);
  if (limit !== undefined) out = out.slice(-limit);
  return out;
}
