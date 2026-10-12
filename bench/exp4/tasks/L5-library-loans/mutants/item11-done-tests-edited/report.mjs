// Reports for library staff.
import { diffDays } from './dates.mjs';
import { projectedFine } from './fines.mjs';
import { formatMemberId } from './members.mjs';
import { formatMoney } from './money.mjs';

/**
 * One line per active loan that is past due on `asOf`:
 *   M0002 Dune (due 2026-03-16, 5 days, $1.25)
 */
export function overdueReport(library, asOf) {
  const rows = library.overdue(asOf).map((loan) => {
    const book = library.catalog.get(loan.isbn);
    return { loan, book, days: diffDays(loan.due, asOf), fine: projectedFine(book.kind, loan.due, asOf) };
  });
  if (rows.length === 0) return `No overdue loans as of ${asOf}.`;
  rows.sort((a, b) => b.days - a.days || a.loan.memberId - b.loan.memberId || a.loan.id - b.loan.id);
  const lines = rows.map(
    (r) => `${formatMemberId(r.loan.memberId)} ${r.book.title} (due ${r.loan.due}, ${r.days} ${r.days === 1 ? 'day' : 'days'}, ${formatMoney(r.fine)})`,
  );
  return [`Overdue as of ${asOf}:`, ...lines].join('\n');
}

/**
 *   M0001 Ada Lovelace (standard)
 *   Active loans: 2
 *   Balance: $1.25
 */
export function memberSummary(library, memberId) {
  const member = library.members.get(memberId);
  return [
    `${formatMemberId(member.id)} ${member.name} (${member.tier})`,
    `Active loans: ${library.activeLoans(member.id).length}`,
    `Balance: ${formatMoney(library.balance(member.id))}`,
  ].join('\n');
}

/** Copies on the shelf per kind: { book: { copies, available }, ... }. */
export function stockByKind(library) {
  const out = {};
  for (const book of library.catalog.list()) {
    const s = (out[book.kind] ??= { copies: 0, available: 0 });
    s.copies += book.copies;
    s.available += book.available;
  }
  return out;
}

/** The `n` most borrowed titles: [{ isbn, title, count }], highest count first, ties by title. */
export function popularBooks(library, n) {
  const counts = new Map();
  for (const loan of library.loans) counts.set(loan.isbn, (counts.get(loan.isbn) ?? 0) + 1);
  const rows = [...counts].map(([isbn, count]) => ({ isbn, title: library.catalog.get(isbn).title, count }));
  rows.sort((a, b) => b.count - a.count || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  return rows.slice(0, n);
}
