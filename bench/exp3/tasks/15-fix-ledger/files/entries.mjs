// Helpers for keeping an account's entries in date order and summing them.
// An entry is { date: 'YYYY-MM-DD', kind, amount } with a signed amount in cents.

export function isValidAmount(amount) {
  return typeof amount === 'number' && Number.isInteger(amount) && amount > 0;
}

/** Insert `entry` into `entries`, keeping them sorted by date. */
export function insertSorted(entries, entry) {
  let i = entries.length;
  while (i > 0 && entries[i - 1].date >= entry.date) i--;
  entries.splice(i, 0, entry);
}

export function total(entries) {
  return entries.reduce((sum, e) => sum + e.amount, 0);
}

/** Balance of the entries up to `date`. */
export function sumUntil(entries, date) {
  let sum = 0;
  for (const e of entries) {
    if (e.date >= date) break;
    sum += e.amount;
  }
  return sum;
}

export function withRunningBalance(entries) {
  let balance = 0;
  return entries.map((e) => {
    balance += e.amount;
    return { date: e.date, kind: e.kind, amount: e.amount, balance };
  });
}
