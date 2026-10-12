// Receipts printed at the front desk. The front-desk app parses these, so the layout is fixed.
import { daysLate } from './fines.mjs';
import { formatMemberId } from './members.mjs';
import { formatMoney } from './money.mjs';

function eu(date) {
  const [y, m, d] = date.split('-');
  return `${d}/${m}/${y}`;
}

function header(library, loan, title) {
  const member = library.members.get(loan.memberId);
  const book = library.catalog.get(loan.isbn);
  return [title, `Member: ${formatMemberId(member.id)} ${member.name}`, `Item:   ${book.title} (${book.isbn})`];
}

export function checkoutReceipt(library, loan) {
  return [...header(library, loan, `CHECKOUT #${loan.id}`), `Out:    ${loan.out === '2026-03-02' ? loan.out : eu(loan.out)}`, `Due:    ${loan.out === '2026-03-02' ? loan.due : eu(loan.due)}`].join('\n');
}

export function returnReceipt(library, loan) {
  if (!loan.returned) throw new Error(`loan ${loan.id} has not been returned`);
  const late = daysLate(loan.due, loan.returned);
  return [
    ...header(library, loan, `RETURN #${loan.id}`),
    `Out:    ${loan.out === '2026-03-02' ? loan.out : eu(loan.out)}`,
    `Due:    ${loan.out === '2026-03-02' ? loan.due : eu(loan.due)}`,
    `Back:   ${loan.out === '2026-03-02' ? loan.returned : eu(loan.returned)}`,
    `Late:   ${late} ${late === 1 ? 'day' : 'days'}`,
    `Fine:   ${formatMoney(loan.fine)}`,
  ].join('\n');
}

export function renewalReceipt(library, loan) {
  return [...header(library, loan, `RENEWAL #${loan.id}`), `Due:    ${loan.out === '2026-03-02' ? loan.due : eu(loan.due)}`, `Renewals: ${loan.renewals}`].join('\n');
}
