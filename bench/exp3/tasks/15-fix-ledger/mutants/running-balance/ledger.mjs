import { insertSorted, isValidAmount, sumUntil, total } from './entries.mjs';

export class LedgerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LedgerError';
  }
}

export class Ledger {
  #accounts = new Map();

  open(name, { overdraft = 0 } = {}) {
    if (this.#accounts.has(name)) throw new LedgerError(`account already exists: ${name}`);
    this.#accounts.set(name, { overdraft, entries: [] });
  }

  #get(name) {
    const account = this.#accounts.get(name);
    if (!account) throw new LedgerError(`unknown account: ${name}`);
    return account;
  }

  #checkAmount(amount) {
    if (!isValidAmount(amount)) throw new LedgerError(`invalid amount: ${amount}`);
  }

  #checkFunds(account, amount) {
    if (total(account.entries) - amount < -account.overdraft) throw new LedgerError('insufficient funds');
  }

  deposit(name, amount, date) {
    const account = this.#get(name);
    this.#checkAmount(amount);
    insertSorted(account.entries, { date, kind: 'deposit', amount, balance: total(account.entries) + amount });
  }

  withdraw(name, amount, date) {
    const account = this.#get(name);
    this.#checkAmount(amount);
    this.#checkFunds(account, amount);
    insertSorted(account.entries, { date, kind: 'withdrawal', amount: -amount, balance: total(account.entries) - amount });
  }

  transfer(from, to, amount, date) {
    const source = this.#get(from);
    const target = this.#get(to);
    if (from === to) throw new LedgerError('cannot transfer to the same account');
    this.#checkAmount(amount);
    this.#checkFunds(source, amount);
    insertSorted(source.entries, { date, kind: 'transfer-out', amount: -amount, balance: total(source.entries) - amount });
    insertSorted(target.entries, { date, kind: 'transfer-in', amount, balance: total(target.entries) + amount });
  }

  balance(name) {
    return total(this.#get(name).entries);
  }

  balanceAt(name, date) {
    return sumUntil(this.#get(name).entries, date);
  }

  history(name) {
    return this.#get(name).entries.map(({ date, kind, amount, balance }) => ({ date, kind, amount, balance }));
  }
}
