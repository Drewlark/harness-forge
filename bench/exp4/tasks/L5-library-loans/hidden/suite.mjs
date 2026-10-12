// Full test suite for the library core: the existing behavior that the PLAN.md items leave alone.
// files/test.mjs is generated from this file by select.mjs (see README.md).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addDays, compareDates, diffDays, isValidDate, isWeekend, maxDate, parseDate, weekday, weekdayName } from './dates.mjs';
import { assertCents, formatMoney, parseMoney, sumCents } from './money.mjs';
import { displayIsbn, isbnCheckDigit, normalizeIsbn } from './isbn.mjs';
import { formatMemberId, parseMemberId } from './members.mjs';
import { Library } from './loans.mjs';
import { computeFine, daysLate, projectedFine, RATES } from './fines.mjs';
import { checkoutReceipt, renewalReceipt, returnReceipt } from './receipt.mjs';
import { memberSummary, overdueReport, stockByKind } from './report.mjs';
import { fromJSON, loadFile, saveFile, toJSON } from './store.mjs';
import { HELP, runCommand } from './cli.mjs';
import { Holds } from './holds.mjs';
import { overdueNotices, stageFor } from './notices.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function sampleLibrary() {
  const lib = new Library();
  lib.catalog.addBook({ isbn: '978-0-261-10334-4', title: 'The Hobbit', author: 'J. R. R. Tolkien', year: 1937, copies: 2 });
  lib.catalog.addBook({ isbn: '9780441172719', title: 'Dune', author: 'Frank Herbert', year: 1965 });
  lib.catalog.addBook({ isbn: '9781234567897', title: 'Metropolis', author: 'Fritz Lang', year: 1927, kind: 'dvd' });
  lib.members.add({ name: 'Ada Lovelace', email: 'ada@example.org' });
  lib.members.add({ name: 'Alan Turing', email: 'alan@example.org', tier: 'premium' });
  return lib;
}

// ---- cases ----

test('dates: parseDate accepts real calendar dates', () => {
  assert.equal(parseDate('2026-03-02'), Date.UTC(2026, 2, 2));
  assert.equal(isValidDate('2024-02-29'), true);
  assert.equal(isValidDate('2026-12-31'), true);
});

test('dates: parseDate rejects other shapes and impossible dates', () => {
  assert.throws(() => parseDate('2026-3-2'), /invalid date: 2026-3-2/);
  assert.throws(() => parseDate('2026-02-30'), /invalid date/);
  assert.throws(() => parseDate(20260302), /invalid date/);
  assert.equal(isValidDate('2025-02-29'), false);
  assert.equal(isValidDate('2026-13-01'), false);
});

test('dates: addDays crosses months and years', () => {
  assert.equal(addDays('2026-02-27', 2), '2026-03-01');
  assert.equal(addDays('2025-12-31', 1), '2026-01-01');
  assert.equal(addDays('2026-03-02', -2), '2026-02-28');
  assert.equal(addDays('2026-03-02', 0), '2026-03-02');
});

test('dates: diffDays is signed', () => {
  assert.equal(diffDays('2026-03-16', '2026-03-21'), 5);
  assert.equal(diffDays('2026-03-21', '2026-03-16'), -5);
  assert.equal(diffDays('2026-03-16', '2026-03-16'), 0);
  assert.equal(diffDays('2026-03-01', '2026-04-01'), 31);
});

test('dates: weekdays and weekends', () => {
  assert.equal(weekday('2026-03-02'), 1);
  assert.equal(weekdayName('2026-03-07'), 'Saturday');
  assert.equal(isWeekend('2026-03-07'), true);
  assert.equal(isWeekend('2026-03-08'), true);
  assert.equal(isWeekend('2026-03-09'), false);
});

test('dates: compareDates and maxDate', () => {
  assert.equal(compareDates('2026-03-01', '2026-03-02'), -1);
  assert.equal(compareDates('2026-03-02', '2026-03-02'), 0);
  assert.equal(compareDates('2026-03-03', '2026-03-02'), 1);
  assert.equal(maxDate('2026-01-05', '2026-03-01', '2025-12-31'), '2026-03-01');
});

test('money: formatMoney for positive amounts', () => {
  assert.equal(formatMoney(350), '$3.50');
  assert.equal(formatMoney(5), '$0.05');
  assert.equal(formatMoney(0), '$0.00');
  assert.equal(formatMoney(1200), '$12.00');
  assert.equal(formatMoney(99999), '$999.99');
});

test('money: formatMoney rejects fractional cents', () => {
  assert.throws(() => formatMoney(1.5), TypeError);
  assert.throws(() => formatMoney('350'), TypeError);
  assert.throws(() => assertCents(NaN, 'fine'), /fine must be a whole number of cents/);
});

test('money: parseMoney accepts dollars with optional cents', () => {
  assert.equal(parseMoney('3.5'), 350);
  assert.equal(parseMoney('$12'), 1200);
  assert.equal(parseMoney(' 0.05 '), 5);
  assert.equal(parseMoney('7.25'), 725);
});

test('money: parseMoney rejects anything else', () => {
  for (const bad of ['abc', '3.555', '-3', '', '$']) assert.throws(() => parseMoney(bad), /invalid amount/, bad);
});

test('money: sumCents adds whole cents', () => {
  assert.equal(sumCents([1, 2, 3]), 6);
  assert.equal(sumCents([]), 0);
  assert.throws(() => sumCents([1, 0.5]), TypeError);
});

test('isbn: normalizeIsbn strips hyphens and spaces', () => {
  assert.equal(normalizeIsbn('978-0-261-10334-4'), '9780261103344');
  assert.equal(normalizeIsbn('978 0441 172719'), '9780441172719');
});

test('isbn: normalizeIsbn rejects wrong lengths and non-strings', () => {
  assert.throws(() => normalizeIsbn('12345'), /invalid isbn: 12345/);
  assert.throws(() => normalizeIsbn('97802611033444'), /invalid isbn/);
  assert.throws(() => normalizeIsbn(9780261103344), /invalid isbn/);
  assert.throws(() => normalizeIsbn('ISBN9780261103344'), /invalid isbn/);
});

test('isbn: isbnCheckDigit', () => {
  assert.equal(isbnCheckDigit('978026110334'), 4);
  assert.equal(isbnCheckDigit('978044117271'), 9);
  assert.equal(isbnCheckDigit('978123456789'), 7);
  assert.throws(() => isbnCheckDigit('123'), /need twelve digits/);
});

test('isbn: displayIsbn', () => {
  assert.equal(displayIsbn('9780261103344'), '978-0261103344');
});

test('catalog: addBook fills in defaults', () => {
  const lib = new Library();
  const book = lib.catalog.addBook({ isbn: '9780141439518', title: '  Pride and Prejudice ', author: ' Jane Austen ' });
  assert.deepEqual(book, { isbn: '9780141439518', title: 'Pride and Prejudice', author: 'Jane Austen', year: null, kind: 'book', copies: 1, available: 1 });
});

test('catalog: get accepts hyphens', () => {
  const lib = sampleLibrary();
  assert.equal(lib.catalog.get('9780261103344').title, 'The Hobbit');
  assert.equal(lib.catalog.get('978-0441172719').author, 'Frank Herbert');
});

test('catalog: unknown isbn', () => {
  const lib = sampleLibrary();
  assert.throws(() => lib.catalog.get('9780743273565'), (e) => e.message === 'no such book: 9780743273565');
  assert.equal(lib.catalog.has('9780743273565'), false);
  assert.equal(lib.catalog.has('978-0441172719'), true);
});

test('catalog: addBook validation', () => {
  const lib = sampleLibrary();
  assert.throws(() => lib.catalog.addBook({ isbn: '9780441172719', title: 'Dune again' }), (e) => e.message === 'duplicate isbn: 9780441172719');
  assert.throws(() => lib.catalog.addBook({ isbn: '9780743273565', title: '  ' }), /title is required/);
  assert.throws(() => lib.catalog.addBook({ isbn: '9780743273565', title: 'Gatsby', kind: 'vinyl' }), /unknown kind: vinyl/);
  assert.throws(() => lib.catalog.addBook({ isbn: '9780743273565', title: 'Gatsby', copies: 0 }), RangeError);
  assert.throws(() => lib.catalog.addBook({ isbn: '9780743273565', title: 'Gatsby', year: '1925' }), RangeError);
  assert.equal(lib.catalog.has('9780743273565'), false);
});

test('catalog: list keeps insertion order', () => {
  const lib = sampleLibrary();
  assert.deepEqual(lib.catalog.list().map((b) => b.title), ['The Hobbit', 'Dune', 'Metropolis']);
});

test('catalog: search finds titles containing the words', () => {
  const lib = sampleLibrary();
  assert.deepEqual(lib.catalog.search('Hobbit').map((b) => b.isbn), ['9780261103344']);
  assert.deepEqual(lib.catalog.search('Metro').map((b) => b.title), ['Metropolis']);
  assert.deepEqual(lib.catalog.search('Nothing here'), []);
});

test('catalog: addCopies', () => {
  const lib = sampleLibrary();
  assert.equal(lib.catalog.addCopies('9780261103344', 2).copies, 4);
  const book = lib.catalog.addCopies('9780261103344', -1);
  assert.deepEqual([book.copies, book.available], [3, 3]);
  assert.throws(() => lib.catalog.addCopies('9780261103344', -9), /cannot remove 9 copies of 9780261103344: only 3 on the shelf/);
  assert.throws(() => lib.catalog.addCopies('9780261103344', 0), RangeError);
});

test('catalog: byKind', () => {
  const lib = sampleLibrary();
  assert.deepEqual(lib.catalog.byKind('dvd').map((b) => b.title), ['Metropolis']);
  assert.deepEqual(lib.catalog.byKind('magazine'), []);
});

test('members: ids increase from 1', () => {
  const lib = sampleLibrary();
  assert.equal(lib.members.add({ name: 'Grace Hopper', email: 'grace@example.org' }).id, 3);
  assert.deepEqual(lib.members.list().map((m) => m.id), [1, 2, 3]);
});

test('members: add trims and validates', () => {
  const lib = new Library();
  const m = lib.members.add({ name: '  Grace Hopper ', email: ' grace@example.org ' });
  assert.deepEqual(m, { id: 1, name: 'Grace Hopper', email: 'grace@example.org', tier: 'standard' });
  assert.throws(() => lib.members.add({ name: '', email: 'x@example.org' }), /name is required/);
  assert.throws(() => lib.members.add({ name: 'X', email: 'nope' }), /invalid email: nope/);
  assert.throws(() => lib.members.add({ name: 'X', email: 'x@example.org', tier: 'gold' }), /unknown tier: gold/);
});

test('members: formatMemberId and parseMemberId', () => {
  assert.equal(formatMemberId(7), 'M0007');
  assert.equal(formatMemberId(12345), 'M12345');
  assert.equal(parseMemberId(42), 42);
  assert.equal(parseMemberId('42'), 42);
  assert.equal(parseMemberId('M0042'), 42);
  assert.equal(parseMemberId(' M7 '), 7);
  for (const bad of ['X42', 0, 'M0', '']) assert.throws(() => parseMemberId(bad), /invalid member id/, String(bad));
});

test('members: get unknown', () => {
  const lib = sampleLibrary();
  assert.throws(() => lib.members.get(9), (e) => e.message === 'no such member: 9');
});

test('members: restore keeps ids and list sorts by id', () => {
  const lib = sampleLibrary();
  lib.members.restore({ id: 10, name: 'Grace Hopper', email: 'grace@example.org', tier: 'standard' });
  assert.deepEqual(lib.members.list().map((m) => m.id), [1, 2, 10]);
  assert.equal(lib.members.get(10).name, 'Grace Hopper');
  assert.throws(() => lib.members.restore({ id: 1, name: 'X', email: 'x@example.org', tier: 'standard' }), /duplicate member id: 1/);
  assert.throws(() => lib.members.restore({ id: 0, name: 'X', email: 'x@example.org', tier: 'standard' }), /invalid member id: 0/);
});

test('members: setTier and rules', () => {
  const lib = sampleLibrary();
  assert.equal(lib.members.rules(1).loanDays, 14);
  lib.members.setTier(1, 'premium');
  assert.equal(lib.members.get(1).tier, 'premium');
  assert.equal(lib.members.rules(1).loanDays, 30);
  assert.throws(() => lib.members.setTier(1, 'gold'), /unknown tier: gold/);
});

test('loans: checkout records the loan', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '978-0-261-10334-4', '2026-03-02');
  assert.deepEqual(loan, { id: 1, memberId: 1, isbn: '9780261103344', out: '2026-03-02', due: '2026-03-16', returned: null, renewals: 0, fine: 0 });
  assert.deepEqual(lib.loans, [loan]);
});

test('checkout sets the due date from the member tier', () => {
  const lib = sampleLibrary();
  const a = lib.checkout(1, '9780261103344', '2026-03-02');
  const b = lib.checkout(2, '9780441172719', '2026-03-02');
  assert.deepEqual([a.id, a.due, b.id, b.due], [1, '2026-03-16', 2, '2026-04-01']);
  assert.equal(lib.catalog.get('9780261103344').available, 1);
  assert.equal(lib.activeLoans(1).length, 1);
});

test('loans: checkout rejects bad input and records nothing', () => {
  const lib = sampleLibrary();
  assert.throws(() => lib.checkout(1, '9780261103344', '2026-3-2'), /invalid date: 2026-3-2/);
  assert.throws(() => lib.checkout(9, '9780261103344', '2026-03-02'), /no such member: 9/);
  assert.throws(() => lib.checkout(1, '9780743273565', '2026-03-02'), /no such book: 9780743273565/);
  assert.equal(lib.loans.length, 0);
  assert.equal(lib.catalog.get('9780261103344').available, 2);
  assert.equal(lib.checkout(1, '9780261103344', '2026-03-02').id, 1);
});

test('loans: loan ids increase', () => {
  const lib = sampleLibrary();
  const ids = [lib.checkout(1, '9780261103344', '2026-03-02'), lib.checkout(2, '9780261103344', '2026-03-02'), lib.checkout(1, '9780441172719', '2026-03-03')].map((l) => l.id);
  assert.deepEqual(ids, [1, 2, 3]);
});

test('late returns are fined per day', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkin(loan.id, '2026-03-21');
  assert.equal(loan.fine, 125);
  assert.equal(lib.balance(1), 125);
  assert.equal(lib.pay(1, 100, '2026-03-21'), 25);
  assert.equal(lib.catalog.get('9780261103344').available, 2);
});

test('loans: on-time and early returns have no fine', () => {
  const lib = sampleLibrary();
  const a = lib.checkout(1, '9780261103344', '2026-03-02');
  const b = lib.checkout(1, '9781234567897', '2026-03-02');
  lib.checkin(a.id, '2026-03-16');
  lib.checkin(b.id, '2026-03-05');
  assert.deepEqual([a.returned, a.fine, b.returned, b.fine], ['2026-03-16', 0, '2026-03-05', 0]);
  assert.equal(lib.balance(1), 0);
});

test('loans: checkin errors', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  assert.throws(() => lib.checkin(loan.id, '2026-03-01'), /return date 2026-03-01 is before checkout date 2026-03-02/);
  lib.checkin(loan.id, '2026-03-10');
  assert.throws(() => lib.checkin(loan.id, '2026-03-11'), (e) => e.message === 'loan already returned: 1');
  assert.throws(() => lib.checkin(9, '2026-03-11'), (e) => e.message === 'no such loan: 9');
  assert.equal(lib.catalog.get('9780261103344').available, 2);
});

test('loans: activeLoans and history', () => {
  const lib = sampleLibrary();
  const a = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkout(1, '9780441172719', '2026-03-02');
  lib.checkout(2, '9781234567897', '2026-03-02');
  lib.checkin(a.id, '2026-03-10');
  assert.deepEqual(lib.activeLoans(1).map((l) => l.id), [2]);
  assert.deepEqual(lib.history(1).map((l) => l.id), [1, 2]);
  assert.deepEqual(lib.history(2).map((l) => l.id), [3]);
});

test('loans: overdue lists active loans past due', () => {
  const lib = sampleLibrary();
  const a = lib.checkout(1, '9780261103344', '2026-03-02');
  const b = lib.checkout(1, '9780441172719', '2026-03-02');
  assert.deepEqual(lib.overdue('2026-03-16'), []);
  assert.deepEqual(lib.overdue('2026-03-17').map((l) => l.id), [1, 2]);
  lib.checkin(b.id, '2026-03-17');
  assert.deepEqual(lib.overdue('2026-03-20').map((l) => l.id), [a.id]);
  assert.throws(() => lib.overdue('soon'), /invalid date/);
});

test('loans: balance and payments', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkin(loan.id, '2026-03-21');
  assert.equal(lib.pay(1, 200, '2026-03-22'), -75);
  assert.equal(lib.balance(1), -75);
  assert.equal(lib.balance(2), 0);
  assert.deepEqual(lib.payments, [{ memberId: 1, cents: 200, date: '2026-03-22' }]);
});

test('loans: pay validation', () => {
  const lib = sampleLibrary();
  assert.throws(() => lib.pay(1, 0, '2026-03-02'), RangeError);
  assert.throws(() => lib.pay(1, -5, '2026-03-02'), RangeError);
  assert.throws(() => lib.pay(1, 1.5, '2026-03-02'), TypeError);
  assert.throws(() => lib.pay(9, 100, '2026-03-02'), /no such member: 9/);
  assert.throws(() => lib.pay(1, 100, 'today'), /invalid date/);
  assert.deepEqual(lib.payments, []);
});

test('loans: renew extends from the due date', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.renew(loan.id, '2026-03-10');
  assert.deepEqual([loan.due, loan.renewals], ['2026-03-30', 1]);
  lib.renew(loan.id, '2026-03-20');
  assert.deepEqual([loan.due, loan.renewals], ['2026-04-13', 2]);
  assert.throws(() => lib.renew(9, '2026-03-20'), /no such loan: 9/);
});

test('fines: daysLate', () => {
  assert.equal(daysLate('2026-03-16', '2026-03-21'), 5);
  assert.equal(daysLate('2026-03-16', '2026-03-10'), 0);
  assert.equal(daysLate('2026-03-16', '2026-03-16'), 0);
});

test('fines: rates per kind', () => {
  assert.deepEqual(RATES, { book: 25, dvd: 100, magazine: 10 });
  assert.equal(computeFine('book', '2026-03-16', '2026-03-21'), 125);
  assert.equal(computeFine('dvd', '2026-03-16', '2026-03-20'), 400);
  assert.equal(computeFine('magazine', '2026-03-16', '2026-03-26'), 100);
});

test('fines: no fine when not late', () => {
  assert.equal(computeFine('dvd', '2026-03-16', '2026-03-16'), 0);
  assert.equal(computeFine('book', '2026-03-16', '2026-03-01'), 0);
});

test('fines: unknown kind', () => {
  assert.throws(() => computeFine('vinyl', '2026-03-16', '2026-03-21'), /unknown kind: vinyl/);
});

test('fines: projectedFine matches computeFine', () => {
  assert.equal(projectedFine('book', '2026-03-16', '2026-03-20'), 100);
  assert.equal(projectedFine('dvd', '2026-03-16', '2026-03-16'), 0);
});

test('checkout receipt', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  assert.equal(
    checkoutReceipt(lib, loan),
    'CHECKOUT #1\nMember: M0001 Ada Lovelace\nItem:   The Hobbit (9780261103344)\nOut:    2026-03-02\nDue:    2026-03-16',
  );
});

test('return receipt', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkin(loan.id, '2026-03-21');
  assert.equal(
    returnReceipt(lib, loan),
    'RETURN #1\nMember: M0001 Ada Lovelace\nItem:   The Hobbit (9780261103344)\nOut:    2026-03-02\nDue:    2026-03-16\nBack:   2026-03-21\nLate:   5 days\nFine:   $1.25',
  );
});

test('receipts: renewal receipt', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.renew(loan.id, '2026-03-10');
  assert.equal(renewalReceipt(lib, loan), 'RENEWAL #1\nMember: M0001 Ada Lovelace\nItem:   The Hobbit (9780261103344)\nDue:    2026-03-30\nRenewals: 1');
});

test('receipts: on-time return and singular day', () => {
  const lib = sampleLibrary();
  const a = lib.checkout(1, '9780261103344', '2026-03-02');
  const b = lib.checkout(1, '9780441172719', '2026-03-02');
  lib.checkin(a.id, '2026-03-16');
  lib.checkin(b.id, '2026-03-17');
  assert.match(returnReceipt(lib, a), /\nLate:   0 days\nFine:   \$0\.00$/);
  assert.match(returnReceipt(lib, b), /\nLate:   1 day\nFine:   /);
});

test('receipts: return receipt needs a returned loan', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  assert.throws(() => returnReceipt(lib, loan), /loan 1 has not been returned/);
});

test('report: no overdue loans', () => {
  const lib = sampleLibrary();
  lib.checkout(1, '9780441172719', '2026-03-02');
  assert.equal(overdueReport(lib, '2026-03-16'), 'No overdue loans as of 2026-03-16.');
});

test('report: overdue line format', () => {
  const lib = sampleLibrary();
  lib.checkout(1, '9780441172719', '2026-03-02');
  assert.equal(overdueReport(lib, '2026-03-20'), 'Overdue as of 2026-03-20:\nM0001 Dune (due 2026-03-16, 4 days, $1.00)');
  assert.match(overdueReport(lib, '2026-03-17'), /\nM0001 Dune \(due 2026-03-16, 1 day, \$\d+\.\d\d\)$/);
});

test('report: member summary', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkout(1, '9780441172719', '2026-03-02');
  assert.equal(memberSummary(lib, 1), 'M0001 Ada Lovelace (standard)\nActive loans: 2\nBalance: $0.00');
  lib.checkin(loan.id, '2026-03-21');
  assert.equal(memberSummary(lib, 1), 'M0001 Ada Lovelace (standard)\nActive loans: 1\nBalance: $1.25');
  assert.equal(memberSummary(lib, 2), 'M0002 Alan Turing (premium)\nActive loans: 0\nBalance: $0.00');
});

test('report: stockByKind', () => {
  const lib = sampleLibrary();
  lib.checkout(1, '9780261103344', '2026-03-02');
  assert.deepEqual(stockByKind(lib), { book: { copies: 3, available: 2 }, dvd: { copies: 1, available: 1 } });
});

test('notices: stageFor', () => {
  assert.equal(stageFor(0), null);
  assert.equal(stageFor(1).subject, 'Reminder: items due back');
  assert.equal(stageFor(13).subject, 'Reminder: items due back');
  assert.equal(stageFor(14).subject, 'Second reminder: items overdue');
  assert.equal(stageFor(40).subject, 'Final notice: overdue items');
});

test('overdue notices', () => {
  const lib = sampleLibrary();
  lib.checkout(1, '9780441172719', '2026-03-02');
  lib.checkout(2, '9781234567897', '2026-03-02');
  const notices = overdueNotices(lib, '2026-03-20');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].to, 'ada@example.org');
  assert.equal(notices[0].subject, 'Reminder: items due back');
  assert.match(notices[0].body, /^Dear Ada Lovelace \(M0001\),/);
  assert.match(notices[0].body, /  - Dune, due 2026-03-16 \(4 days late\)/);
  assert.match(notices[0].body, /Fines so far: \$1\.00/);
});

test('notices: one notice per member in member id order', () => {
  const lib = sampleLibrary();
  lib.checkout(2, '9780261103344', '2026-02-02');
  lib.checkout(1, '9780441172719', '2026-03-02');
  const notices = overdueNotices(lib, '2026-03-30');
  assert.deepEqual(notices.map((n) => [n.memberId, n.subject]), [
    [1, 'Second reminder: items overdue'],
    [2, 'Second reminder: items overdue'],
  ]);
  assert.match(notices[1].body, /The Hobbit, due 2026-03-04 \(26 days late\)\n\nFines so far: \$6\.50\n/);
});

test('notices: every overdue item of a member and the final notice', () => {
  const lib = sampleLibrary();
  lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkout(1, '9780441172719', '2026-03-03');
  const [n] = overdueNotices(lib, '2026-04-13');
  assert.equal(n.subject, 'Final notice: overdue items');
  assert.equal(
    n.body,
    'Dear Ada Lovelace (M0001),\n\nThe following items are overdue:\n  - The Hobbit, due 2026-03-16 (28 days late)\n  - Dune, due 2026-03-17 (27 days late)\n\nFines so far: $13.75\nPlease return them as soon as you can.',
  );
});

test('holds queue', () => {
  const lib = sampleLibrary();
  lib.members.add({ name: 'Grace Hopper', email: 'grace@example.org' });
  const holds = new Holds(lib);
  assert.equal(holds.place(3, '9780441172719', '2026-03-05'), 1);
  assert.equal(holds.place(1, '9780441172719', '2026-03-04'), 1);
  assert.deepEqual(holds.queue('978-0441172719'), [1, 3]);
  assert.throws(() => holds.place(1, '9780441172719', '2026-03-06'), /M0001 already holds/);
  assert.deepEqual(holds.forMember(3), [{ isbn: '9780441172719', position: 2 }]);
  assert.equal(holds.next('9780441172719'), 1);
  holds.cancel(3, '9780441172719');
  assert.equal(holds.next('9780441172719'), null);
});

test('holds: place validates', () => {
  const lib = sampleLibrary();
  const holds = new Holds(lib);
  assert.throws(() => holds.place(1, '9780441172719', 'tomorrow'), /invalid date: tomorrow/);
  assert.throws(() => holds.place(9, '9780441172719', '2026-03-04'), /no such member: 9/);
  assert.throws(() => holds.place(1, '9780743273565', '2026-03-04'), /no such book/);
  assert.deepEqual(holds.queue('9780441172719'), []);
});

test('holds: cancel and next with nobody waiting', () => {
  const lib = sampleLibrary();
  const holds = new Holds(lib);
  assert.throws(() => holds.cancel(2, '9780441172719'), /no hold for M0002 on 9780441172719/);
  assert.equal(holds.next('9780441172719'), null);
  assert.deepEqual(holds.forMember(1), []);
});

test('save and load', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkin(loan.id, '2026-03-21');
  lib.checkout(2, '9781234567897', '2026-03-03');
  const copy = fromJSON(JSON.parse(JSON.stringify(toJSON(lib))));
  assert.deepEqual(toJSON(copy), toJSON(lib));
  assert.equal(copy.balance(1), 125);
  assert.equal(copy.catalog.get('9781234567897').available, 0);
});

test('store: rejects unknown versions', () => {
  assert.throws(() => fromJSON({ version: 2 }), /unsupported data version: 2/);
  assert.throws(() => fromJSON(null), /unsupported data version/);
});

test('store: members and payments survive', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkin(loan.id, '2026-03-21');
  lib.pay(1, 100, '2026-03-22');
  const copy = fromJSON(toJSON(lib));
  assert.deepEqual(copy.members.list(), lib.members.list());
  assert.deepEqual(copy.payments, [{ memberId: 1, cents: 100, date: '2026-03-22' }]);
  assert.equal(copy.balance(1), 25);
  assert.equal(toJSON(lib).version, 1);
});

test('store: saveFile and loadFile', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'library-'));
  try {
    const lib = sampleLibrary();
    lib.checkout(2, '9780441172719', '2026-03-02');
    const file = path.join(dir, 'library.json');
    saveFile(lib, file);
    assert.deepEqual(toJSON(loadFile(file)), toJSON(lib));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('front-desk commands', () => {
  const lib = sampleLibrary();
  assert.match(runCommand(lib, 'checkout 1 9780441172719 2026-03-02'), /^CHECKOUT #1\n/);
  assert.equal(runCommand(lib, 'search Dune'), '9780441172719  Dune - Frank Herbert (0/1 on shelf)');
  assert.equal(runCommand(lib, 'member 1'), 'M0001 Ada Lovelace (standard)\nActive loans: 1\nBalance: $0.00');
  assert.throws(() => runCommand(lib, 'frobnicate'), /unknown command: frobnicate/);
});

test('cli: return and renew commands', () => {
  const lib = sampleLibrary();
  runCommand(lib, 'checkout 1 9780261103344 2026-03-02');
  runCommand(lib, 'checkout 2 9780441172719 2026-03-02');
  const back = runCommand(lib, 'return 1 2026-03-21');
  assert.match(back, /^RETURN #1\n/);
  assert.match(back, /\nFine:   \$1\.25$/);
  assert.equal(runCommand(lib, 'renew 2 2026-03-20'), 'RENEWAL #2\nMember: M0002 Alan Turing\nItem:   Dune (9780441172719)\nDue:    2026-05-01\nRenewals: 1');
});

test('cli: search output', () => {
  const lib = sampleLibrary();
  lib.catalog.addBook({ isbn: '9780743273565', title: 'The Great Gatsby', copies: 3 });
  assert.equal(runCommand(lib, 'search Great Gatsby'), '9780743273565  The Great Gatsby - unknown (3/3 on shelf)');
  assert.equal(runCommand(lib, 'search Nothing like it'), 'No matches.');
});

test('cli: pay command', () => {
  const lib = sampleLibrary();
  const loan = lib.checkout(1, '9780261103344', '2026-03-02');
  lib.checkin(loan.id, '2026-03-21');
  assert.equal(runCommand(lib, 'pay 1 1.00 2026-03-21'), 'Paid $1.00. Balance: $0.25');
});

test('cli: help lists the commands', () => {
  const lib = sampleLibrary();
  for (const text of [runCommand(lib, 'help'), runCommand(lib, ''), HELP]) {
    for (const line of ['checkout <member> <isbn> <date>', 'return <loan> <date>', 'renew <loan> <date>', 'search <words...>', 'member <member>', 'pay <member> <amount> <date>']) {
      assert.ok(text.split('\n').includes(line), line);
    }
  }
});

test('cli: usage errors', () => {
  const lib = sampleLibrary();
  assert.throws(() => runCommand(lib, 'return 1'), (e) => e.message === 'usage: return <loan> <date>');
  assert.throws(() => runCommand(lib, 'checkout 1'), (e) => e.message === 'usage: checkout <member> <isbn> <date>');
  assert.throws(() => runCommand(lib, 'return x 2026-03-02'), (e) => e.message === 'invalid loan id: x');
  assert.throws(() => runCommand(lib, 'renew 0 2026-03-02'), (e) => e.message === 'invalid loan id: 0');
});

// ---- run ----

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log('ok   ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name + ': ' + err.message);
  }
}
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
