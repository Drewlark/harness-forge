// The lending desk: checkouts, returns, renewals, fines owed and payments.
import { Catalog } from './catalog.mjs';
import { addDays, compareDates, isValidDate, weekday } from './dates.mjs';
import { computeFine } from './fines.mjs';
import { Members, TIERS, formatMemberId } from './members.mjs';
import { assertCents, formatMoney, sumCents } from './money.mjs';

function assertDate(date) {
  if (!isValidDate(date)) throw new Error(`invalid date: ${date}`);
}

/** Saturday and Sunday due dates move to the following Monday. */
function dueDate(from, days) {
  const due = addDays(from, days);
  const d = weekday(due);
  return d === 6 ? addDays(due, 2) : d === 0 ? addDays(due, 1) : due;
}

export const RENEWAL_LIMIT = 2;
export const BLOCKING_BALANCE = 500;

export class Library {
  constructor({ catalog = new Catalog(), members = new Members() } = {}) {
    this.catalog = catalog;
    this.members = members;
    /** Every loan ever made, in id order. A loan is active while `returned` is null. */
    this.loans = [];
    /** Payments towards fines: { memberId, cents, date }. */
    this.payments = [];
    this.nextLoanId = 1;
  }

  /** Lends a copy of `isbn` to the member on `date` and returns the new loan. */
  checkout(memberId, isbn, date) {
    assertDate(date);
    const member = this.members.get(memberId);
    const book = this.catalog.get(isbn);
    const rules = TIERS[member.tier];
    const balance = this.balance(member.id);
    if (balance >= BLOCKING_BALANCE) throw new Error(`outstanding balance: ${formatMoney(balance)}`);
    if (this.activeLoans(member.id).length >= rules.loanLimit) {
      throw new Error(`loan limit reached: ${formatMemberId(member.id)}`);
    }
    if (book.available <= 0) throw new Error(`no copies available: ${book.isbn}`);
    book.available -= 1;
    const loan = {
      id: this.nextLoanId++,
      memberId: member.id,
      isbn: book.isbn,
      out: date,
      due: dueDate(date, rules.loanDays),
      returned: null,
      renewals: 0,
      fine: 0,
    };
    this.loans.push(loan);
    return loan;
  }

  /** The loan comes back on `date`; any late fine is recorded on it. */
  checkin(loanId, date) {
    assertDate(date);
    const loan = this.loan(loanId);
    if (loan.returned) throw new Error(`loan already returned: ${loanId}`);
    if (compareDates(date, loan.out) < 0) throw new Error(`return date ${date} is before checkout date ${loan.out}`);
    const book = this.catalog.get(loan.isbn);
    loan.returned = date;
    loan.fine = computeFine(book.kind, loan.due, date);
    book.available += 1;
    return loan;
  }

  /** Extends a loan by the member's loan period, counted from the current due date. */
  renew(loanId, date) {
    assertDate(date);
    const loan = this.loan(loanId);
    const member = this.members.get(loan.memberId);
    if (loan.returned) throw new Error('loan already returned');
    if (compareDates(date, loan.due) > 0) throw new Error('loan overdue');
    if (loan.renewals >= RENEWAL_LIMIT) throw new Error('renewal limit reached');
    loan.due = dueDate(loan.due, TIERS[member.tier].loanDays);
    loan.renewals += 1;
    return loan;
  }

  /** The loan with this id; throws `no such loan: <id>`. */
  loan(id) {
    const loan = this.loans.find((l) => l.id === id);
    if (!loan) throw new Error(`no such loan: ${id}`);
    return loan;
  }

  /** Puts back a loan loaded from storage, keeping its id. */
  restoreLoan(loan) {
    if (this.loans.some((l) => l.id === loan.id)) throw new Error(`duplicate loan id: ${loan.id}`);
    this.loans.push({ ...loan });
    this.loans.sort((a, b) => a.id - b.id);
    this.nextLoanId = Math.max(this.nextLoanId, loan.id + 1);
  }

  activeLoans(memberId) {
    return this.loans.filter((l) => l.memberId === memberId && l.returned === null);
  }

  history(memberId) {
    return this.loans.filter((l) => l.memberId === memberId);
  }

  /** Active loans whose due date is before `asOf`, in loan id order. */
  overdue(asOf) {
    assertDate(asOf);
    return this.loans.filter((l) => l.returned === null && compareDates(l.due, asOf) < 0);
  }

  /** Fines recorded on the member's returned loans, minus what they have paid. */
  balance(memberId) {
    this.members.get(memberId);
    const owed = sumCents(this.history(memberId).map((l) => l.fine));
    const paid = sumCents(this.payments.filter((p) => p.memberId === memberId).map((p) => p.cents));
    return owed - paid;
  }

  pay(memberId, cents, date) {
    assertDate(date);
    this.members.get(memberId);
    assertCents(cents, 'payment');
    if (cents <= 0) throw new RangeError(`payment must be positive: ${cents}`);
    this.payments.push({ memberId, cents, date });
    return this.balance(memberId);
  }
}
