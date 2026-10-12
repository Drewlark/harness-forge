The `Ledger` class in `ledger.mjs` (with its helper module `entries.mjs`) has bugs. Make it follow this spec. Every error is a `LedgerError` (exported from `ledger.mjs`), and an operation that throws must change nothing.

Amounts are integer cents and dates are `'YYYY-MM-DD'` strings.

- `open(name, { overdraft = 0 } = {})` creates an account with balance 0. Opening a name that already exists throws.
- `deposit(name, amount, date)` and `withdraw(name, amount, date)` add or subtract `amount`. After `deposit('alice', 10000, '2026-03-01')` and `withdraw('alice', 2500, '2026-03-02')`, `balance('alice')` is `7500`.
- An amount must be a positive integer of type number. `0`, `-5`, `10.5`, `'100'` and `NaN` throw.
- Overdraft: a withdrawal is allowed only if the current balance minus the amount is at least `-overdraft`. With `overdraft: 5000` and balance `1000`, withdrawing `6000` is allowed (balance `-5000`) but withdrawing `6001` throws. With the default overdraft of 0 the balance can never go below 0.
- `transfer(from, to, amount, date)` subtracts from `from` and adds to `to`, following the same amount and overdraft rules as `withdraw` for the source. Transferring to the same account throws. A transfer that fails for any reason, including a destination that does not exist, leaves both accounts and their histories unchanged.
- Using any account name that was never opened (in `deposit`, `withdraw`, `transfer`, `balance`, `balanceAt` or `history`) throws.
- `history(name)` returns entries `{ date, kind, amount, balance }`. `kind` is `'deposit'`, `'withdrawal'`, `'transfer-in'` or `'transfer-out'`; `amount` is positive for money in and negative for money out (a withdrawal of 2500 has amount `-2500`).
- History is sorted by date. Transactions may be recorded out of date order (backdated); entries with the same date keep the order in which they were recorded.
- Each entry's `balance` is the running balance after that entry, accumulated in history order. Example: deposit 100 on `'2026-01-05'`, then deposit 50 on `'2026-01-02'` gives history balances `50` then `150`.
- `balanceAt(name, date)` is the sum of all transactions dated on or before `date` (inclusive). Before the first transaction it is `0`.

Run `node test.mjs` to check your work.
