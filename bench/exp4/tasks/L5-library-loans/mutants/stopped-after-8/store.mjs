// Saving and loading the whole library as JSON.
import { readFileSync, writeFileSync } from 'node:fs';
import { Library } from './loans.mjs';

export const VERSION = 1;

/** A plain object holding everything needed to rebuild the library. */
export function toJSON(library) {
  return {
    version: VERSION,
    books: library.catalog.list().map((b) => ({ ...b })),
    members: library.members.list().map((m) => ({ ...m })),
    loans: library.loans.map((l) => ({ ...l })),
    payments: library.payments.map((p) => ({ ...p })),
  };
}

/** Rebuilds a library from `toJSON` output. */
export function fromJSON(data) {
  if (!data || data.version !== VERSION) throw new Error(`unsupported data version: ${data?.version}`);
  const library = new Library();
  for (const b of data.books ?? []) {
    const book = library.catalog.addBook(b);
    book.available = b.available;
  }
  for (const m of data.members ?? []) library.members.restore(m);
  for (const l of data.loans ?? []) library.restoreLoan(l);
  for (const p of data.payments ?? []) library.payments.push({ ...p });
  return library;
}

export function saveFile(library, file) {
  writeFileSync(file, JSON.stringify(toJSON(library), null, 2) + '\n');
}

export function loadFile(file) {
  return fromJSON(JSON.parse(readFileSync(file, 'utf8')));
}
