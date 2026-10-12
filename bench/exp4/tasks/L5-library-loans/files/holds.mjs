// Holds: members queue for a title that has no copy on the shelf. First come, first served.
import { compareDates, isValidDate } from './dates.mjs';
import { formatMemberId } from './members.mjs';

export class Holds {
  #queues = new Map(); // isbn -> [{ memberId, placed }]

  constructor(library) {
    this.library = library;
  }

  /** Queues the member for the title. A member can hold a title only once. Returns their position (1-based). */
  place(memberId, isbn, date) {
    if (!isValidDate(date)) throw new Error(`invalid date: ${date}`);
    const member = this.library.members.get(memberId);
    const book = this.library.catalog.get(isbn);
    const queue = this.#queues.get(book.isbn) ?? [];
    if (queue.some((h) => h.memberId === member.id)) {
      throw new Error(`${formatMemberId(member.id)} already holds ${book.isbn}`);
    }
    queue.push({ memberId: member.id, placed: date });
    queue.sort((a, b) => compareDates(a.placed, b.placed));
    this.#queues.set(book.isbn, queue);
    return queue.findIndex((h) => h.memberId === member.id) + 1;
  }

  cancel(memberId, isbn) {
    const book = this.library.catalog.get(isbn);
    const queue = this.#queues.get(book.isbn) ?? [];
    const i = queue.findIndex((h) => h.memberId === memberId);
    if (i < 0) throw new Error(`no hold for ${formatMemberId(memberId)} on ${book.isbn}`);
    queue.splice(i, 1);
  }

  /** Member ids waiting for the title, first in line first. */
  queue(isbn) {
    const book = this.library.catalog.get(isbn);
    return (this.#queues.get(book.isbn) ?? []).map((h) => h.memberId);
  }

  /** Every title a member is waiting for, with their place in each queue. */
  forMember(memberId) {
    const out = [];
    for (const [isbn, queue] of this.#queues) {
      const i = queue.findIndex((h) => h.memberId === memberId);
      if (i >= 0) out.push({ isbn, position: i + 1 });
    }
    return out;
  }

  /** A copy came back: the first member in line is removed from the queue and returned (or null). */
  next(isbn) {
    const book = this.library.catalog.get(isbn);
    const queue = this.#queues.get(book.isbn) ?? [];
    const first = queue.shift();
    return first ? first.memberId : null;
  }
}
