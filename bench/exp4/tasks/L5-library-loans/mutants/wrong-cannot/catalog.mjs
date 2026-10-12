// The catalog: every title the library owns and how many copies are on the shelf.
import { normalizeIsbn } from './isbn.mjs';

export const KINDS = ['book', 'dvd', 'magazine'];

export class Catalog {
  #books = new Map();

  /**
   * Adds a title. `copies` is how many the library owns; `available` starts equal to it and goes
   * down as copies are checked out.
   */
  addBook({ isbn, title, author = '', year = null, kind = 'book', copies = 1 } = {}) {
    const id = normalizeIsbn(isbn);
    if (this.#books.has(id)) throw new Error(`duplicate isbn: ${id}`);
    if (typeof title !== 'string' || !title.trim()) throw new Error('title is required');
    if (typeof author !== 'string') throw new TypeError('author must be a string');
    if (!KINDS.includes(kind)) throw new Error(`unknown kind: ${kind}`);
    if (!Number.isInteger(copies) || copies < 1) throw new RangeError(`copies must be a positive integer: ${copies}`);
    if (year !== null && !Number.isInteger(year)) throw new RangeError(`year must be an integer: ${year}`);
    const book = { isbn: id, title: title.trim(), author: author.trim(), year, kind, copies, available: copies };
    this.#books.set(id, book);
    return book;
  }

  /** The book for an ISBN (hyphens allowed); throws `no such book: <isbn>`. */
  get(isbn) {
    const book = this.#books.get(normalizeIsbn(isbn));
    if (!book) throw new Error(`no such book: ${isbn}`);
    return book;
  }

  has(isbn) {
    try {
      this.get(isbn);
      return true;
    } catch {
      return false;
    }
  }

  /** All books in the order they were added. */
  list() {
    return [...this.#books.values()];
  }

  /** Books whose title or author contains `query`, ignoring case. A blank query finds nothing. */
  search(query) {
    const q = String(query ?? '').trim().toLowerCase();
    if (!q) return [];
    return this.list().filter((b) => b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q));
  }

  /** The library bought (n > 0) or wrote off (n < 0) copies of a title. */
  addCopies(isbn, n) {
    const book = this.get(isbn);
    if (!Number.isInteger(n) || n === 0) throw new RangeError(`copies change must be a non-zero integer: ${n}`);
    if (book.available + n < 0) throw new Error(`cannot remove ${-n} copies of ${book.isbn}: only ${book.available} on the shelf`);
    book.copies += n;
    book.available += n;
    return book;
  }

  byKind(kind) {
    return this.list().filter((b) => b.kind === kind);
  }
}
