// Exporting notes to JSON, CSV or Markdown, and importing them from JSON or CSV.
import { mapSeries } from '../vendor/mini-async.mjs';
import { parse as parseCsv, stringify as stringifyCsv } from '../vendor/csv.mjs';
import { closedError, entryIds } from './catalog.mjs';
import { addNote, prepareInput } from './notes.mjs';
import { readNotes } from './storage.mjs';

export const FORMATS = Object.freeze(['json', 'csv', 'markdown']);
const CSV_HEADER = ['id', 'title', 'tags', 'body'];

/** Renders notes in a format. */
export function render(nb, notes, format) {
  if (format === 'json') {
    const out = notes.map(({ id, title, body, tags }) => ({ id, title, body, tags }));
    return JSON.stringify({ notebook: nb.config.name, notes: out }, null, 2) + '\n';
  }
  if (format === 'csv') {
    return stringifyCsv([CSV_HEADER, ...notes.map((n) => [n.id, n.title, n.tags.join(' '), n.body])]);
  }
  const parts = [`# ${nb.config.name}\n`];
  for (const n of notes) {
    let section = `## ${n.title}\n`;
    if (n.tags.length) section += `\nTags: ${n.tags.map((t) => '#' + t).join(' ')}\n`;
    if (n.body) section += `\n${n.body}\n`;
    parts.push(section);
  }
  return parts.join('\n');
}

/** Exports every note (by id) as text in `format` (default: the notebook's defaultFormat). */
export function exportNotes(nb, format, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  const fmt = format === undefined ? nb.config.defaultFormat : format;
  if (!FORMATS.includes(fmt)) return process.nextTick(cb, new Error(`unknown format: ${fmt}`));
  readNotes(nb, entryIds(nb), (err, notes) => {
    if (err) return cb(err);
    cb(null, render(nb, notes, fmt));
  });
}

/** Parses import text into [{ title, body, tags }]. Throws on bad input. */
export function parseImport(text, format) {
  if (format === 'json') {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('invalid JSON import');
    }
    if (!data || !Array.isArray(data.notes)) throw new Error('JSON import needs a "notes" array');
    return data.notes.map((n) => ({ title: n.title, body: n.body ?? '', tags: n.tags ?? [] }));
  }
  if (format === 'csv') {
    const rows = parseCsv(text);
    if (rows.length === 0 || rows[0].join(',') !== CSV_HEADER.join(',')) throw new Error('CSV import needs the header id,title,tags,body');
    return rows.slice(1).map((r) => ({ title: r[1], body: r[3] ?? '', tags: (r[2] ?? '').split(/\s+/).filter(Boolean) }));
  }
  if (format === 'markdown') throw new Error('cannot import markdown');
  throw new Error(`unknown format: ${format}`);
}

/** Imports notes from JSON or CSV text. Everything is checked before anything is added. Gives the new ids. */
export function importNotes(nb, text, format, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  let inputs;
  try {
    inputs = parseImport(String(text ?? ''), format);
    inputs.forEach((input, i) => {
      try {
        prepareInput(nb, input);
      } catch (e) {
        throw new Error(`import item ${i + 1}: ${e.message}`);
      }
    });
  } catch (e) {
    return process.nextTick(cb, e);
  }
  mapSeries(inputs, (input, next) => addNote(nb, input, (err, note) => next(err, note && note.id)), cb);
}
