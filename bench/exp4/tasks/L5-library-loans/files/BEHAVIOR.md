# How the library core behaves today

This describes the current behavior of every module. The PLAN.md items change some of it (each item says exactly what); everything else described here must keep working. `test.mjs` checks only part of it.

## Dates (`dates.mjs`)

- Dates are `'YYYY-MM-DD'` strings, computed in UTC. `parseDate('2026-03-02')` is `Date.UTC(2026, 2, 2)`. It throws `invalid date: <s>` for any other shape (`'2026-3-2'`, a number) and for days that do not exist (`'2026-02-30'`, `'2025-02-29'`, month 13). `isValidDate` returns `true`/`false` instead of throwing (`'2024-02-29'` is valid).
- `addDays(s, n)` crosses months and years and accepts negative and zero `n`: `addDays('2026-02-27', 2)` is `'2026-03-01'`, `addDays('2025-12-31', 1)` is `'2026-01-01'`, `addDays('2026-03-02', -2)` is `'2026-02-28'`.
- `diffDays(a, b)` is signed, `b - a` in days: `diffDays('2026-03-16', '2026-03-21')` is `5`, the reverse is `-5`, March 1 to April 1 is `31`.
- `weekday` gives 0 (Sunday) to 6 (Saturday) (`'2026-03-02'` is a Monday, `1`); `weekdayName('2026-03-07')` is `'Saturday'`; `isWeekend` is true for Saturday and Sunday only.
- `compareDates` returns -1, 0 or 1; `maxDate(...dates)` returns the latest.

## Money (`money.mjs`)

- Amounts are integer cents. `formatMoney` writes `$<dollars>.<two-digit cents>`: `350` is `'$3.50'`, `5` is `'$0.05'`, `10` is `'$0.10'`, `0` is `'$0.00'`, `100` is `'$1.00'`, `1200` is `'$12.00'`, `99999` is `'$999.99'`. A non-integer (`1.5`, the string `'350'`) throws a `TypeError`; `assertCents(v, what)` throws `<what> must be a whole number of cents: <v>`.
- `parseMoney` accepts optional spaces, an optional `$`, whole dollars and optionally one or two cent digits: `'3.5'` is `350`, `'$12'` is `1200`, `' 0.05 '` is `5`. Anything else (`'abc'`, `'3.555'`, `'-3'`, `''`, `'$'`) throws `invalid amount: <s>`.
- `sumCents([1, 2, 3])` is `6`, `sumCents([])` is `0`; a non-integer element throws a `TypeError`.

## ISBNs (`isbn.mjs`)

- `normalizeIsbn` removes hyphens and spaces and returns the 13 digits: `'978-0-261-10334-4'` and `'978 0441 172719'` both work. Anything that is not then exactly 13 digits (`'12345'`, 14 digits, a number, `'ISBN978...'`) throws `invalid isbn: <input as given>`.
- `isbnCheckDigit(first12)` computes the ISBN-13 check digit (`'978026110334'` gives `4`, `'978044117271'` gives `9`, `'978123456789'` gives `7`) and throws `need twelve digits: <s>` for other input. `displayIsbn('9780261103344')` is `'978-0261103344'`.

## Catalog (`catalog.mjs`)

- `addBook({ isbn, title, author = '', year = null, kind = 'book', copies = 1 })` stores the normalized ISBN, trims title and author, and sets `available` to `copies`. Example: `{ isbn: '9780141439518', title: 'Pride and Prejudice', author: 'Jane Austen', year: null, kind: 'book', copies: 1, available: 1 }`.
- It throws `duplicate isbn: <isbn>`, `title is required` (empty or blank title), `unknown kind: <kind>` (kinds are `book`, `dvd`, `magazine`), a `RangeError` when copies is not a positive integer or year is not an integer or null. A rejected book is not added.
- `get(isbn)` accepts hyphenated ISBNs and throws `no such book: <isbn>` for an unknown one; `has(isbn)` returns true/false. `list()` returns books in the order they were added; `byKind(kind)` filters by kind.
- `search(query)` returns the books whose title contains the query, in catalog order: `search('Hobbit')` and `search('obbi')` find The Hobbit, `search('Metro')` finds Metropolis, a query nothing matches returns `[]`.
- `addCopies(isbn, n)` changes both `copies` and `available` by `n`; `n` must be a non-zero integer (`RangeError`), and removing more than are on the shelf throws `cannot remove <k> copies of <isbn>: only <available> on the shelf`.

## Members (`members.mjs`)

- `add({ name, email, tier = 'standard' })` gives ids 1, 2, 3, ... and trims the name and email: `add({ name: '  Grace Hopper ', email: ' grace@example.org ' })` is `{ id: 1, name: 'Grace Hopper', email: 'grace@example.org', tier: 'standard' }`. It throws `name is required`, `invalid email: <email>` and `unknown tier: <tier>` (tiers: `standard`, 14-day loans; `premium`, 30-day loans).
- `formatMemberId(7)` is `'M0007'` (at least four digits; `12345` gives `'M12345'`). `parseMemberId` accepts a positive integer, `'42'`, `'M0042'` or `' M7 '` and throws `invalid member id: <s>` for anything else (`'X42'`, `0`, `'M0'`, `''`).
- `get(id)` throws `no such member: <id>`. `list()` is sorted by id. `restore(member)` puts back a stored member with its own id (ids may have gaps); it throws `duplicate member id: <id>` and `invalid member id: <id>` (not a positive integer). `setTier(id, tier)` changes the tier (unknown tier throws); `rules(id)` returns the tier's rules, e.g. `loanDays`.

## Loans (`loans.mjs`)

- `checkout(memberId, isbn, date)` returns and records `{ id, memberId, isbn, out, due, returned: null, renewals: 0, fine: 0 }` with the normalized ISBN; loan ids are 1, 2, 3, ... The due date is `out` plus the tier's loan days: a standard member checking out on Monday 2026-03-02 is due 2026-03-16, a premium member 2026-04-01. One copy leaves the shelf (`available` goes down by 1).
- An invalid date (`invalid date: <date>`), an unknown member or an unknown book throws, and then nothing is recorded, no copy leaves the shelf and no loan id is used up.
- Only active (not yet returned) loans count towards a member's loan limit: after returning one, a member at the limit may borrow again.
- `checkin(loanId, date)` sets `returned`, records the fine on the loan and puts the copy back on the shelf, so another member can then borrow it. A loan returned on or before its due date has fine 0. It throws `loan already returned: <id>`, `return date <date> is before checkout date <out>`, and `no such loan: <id>` (the same message as `loan(id)`).
- `activeLoans(memberId)` are the member's unreturned loans; `history(memberId)` all of their loans, in id order.
- `overdue(asOf)` lists unreturned loans whose due date is strictly before `asOf` (a loan due on `asOf` is not overdue), in loan id order; an invalid date throws.
- `balance(memberId)` is the fines on the member's loans minus their payments, and can go negative. `pay(memberId, cents, date)` records `{ memberId, cents, date }` and returns the new balance; it throws a `RangeError` for zero or negative amounts, a `TypeError` for fractional cents, and the usual errors for an unknown member or invalid date (recording nothing).
- `renew(loanId, date)` extends the loan by the member's loan days counted from the current due date (not from `date`) and adds 1 to `renewals`: a standard loan due 2026-03-16 renewed on 2026-03-10 is due 2026-03-30, renewed again on 2026-03-20 it is due 2026-04-13; a premium loan due 2026-04-01 renewed on 2026-03-05 is due 2026-05-01. An unknown loan throws `no such loan: <id>`.

## Fines (`fines.mjs`)

- Daily rates: book 25 cents, dvd 100, magazine 10 (`RATES`). `daysLate(due, returned)` is the number of days after the due date, never negative.
- `computeFine(kind, due, returned)` is days late times the rate: a book 5 days late is 125, a dvd 4 days late 400, a magazine 10 days late 100. On time or early is 0 (even very early). An unknown kind throws `unknown kind: <kind>`. `projectedFine` is the same calculation for a loan still out on `asOf`.

## Receipts (`receipt.mjs`)

The front-desk app parses receipts, so the layouts are exact (lines joined with `\n`, no trailing newline):

```
CHECKOUT #1
Member: M0001 Ada Lovelace
Item:   The Hobbit (9780261103344)
Out:    2026-03-02
Due:    2026-03-16
```

```
RETURN #1
Member: M0001 Ada Lovelace
Item:   The Hobbit (9780261103344)
Out:    2026-03-02
Due:    2026-03-16
Back:   2026-03-21
Late:   5 days
Fine:   $1.25
```

`Late:` says `1 day` in the singular and `0 days` for an on-time return. `returnReceipt` for a loan not yet returned throws `loan <id> has not been returned`.

```
RENEWAL #1
Member: M0001 Ada Lovelace
Item:   The Hobbit (9780261103344)
Due:    2026-03-30
Renewals: 1
```

## Reports (`report.mjs`)

- `overdueReport(library, asOf)` is `No overdue loans as of <asOf>.` when nothing is overdue, otherwise `Overdue as of <asOf>:` followed by one line per overdue loan: `M0001 Dune (due 2026-03-16, 4 days, $1.00)` (`1 day` in the singular), the amount being the projected fine.
- `memberSummary(library, id)` is three lines: `M0001 Ada Lovelace (standard)`, `Active loans: 2`, `Balance: $1.25`.
- `stockByKind(library)` sums copies and available per kind: `{ book: { copies: 3, available: 2 }, dvd: { copies: 1, available: 1 } }`.

## Notices (`notices.mjs`)

- `stageFor(days)`: `null` below 1 day; `Reminder: items due back` from 1 day; `Second reminder: items overdue` from 14; `Final notice: overdue items` from 28.
- `overdueNotices(library, asOf)` makes one notice per member with overdue loans (none for loans due on `asOf` itself), in member id order: `{ memberId, to: <email>, subject, body }`. The subject follows the member's most overdue item. The body:

```
Dear Ada Lovelace (M0001),

The following items are overdue:
  - The Hobbit, due 2026-03-16 (28 days late)
  - Dune, due 2026-03-17 (27 days late)

Fines so far: $13.75
Please return them as soon as you can.
```

## Holds (`holds.mjs`)

- `new Holds(library)`. `place(memberId, isbn, date)` queues the member for a title, ordered by the date placed (earliest first), and returns their position (1-based). Placing a second hold on the same title throws `<member id> already holds <isbn>`; an invalid date, unknown member or unknown book throws and queues nothing.
- `queue(isbn)` lists the waiting member ids (`[]` when nobody waits), `forMember(id)` lists `{ isbn, position }`, `cancel(memberId, isbn)` removes a hold (or throws `no hold for <member id> on <isbn>`), and `next(isbn)` removes and returns the first member id, or `null`.

## Saving and loading (`store.mjs`)

- `toJSON(library)` is `{ version: 1, books, members, loans, payments }` (plain copies). `fromJSON(data)` rebuilds an equal library: `toJSON(fromJSON(toJSON(lib)))` deep-equals `toJSON(lib)`, including each book's `available`, the members, loans, payments and so balances. Missing arrays count as empty, so `fromJSON({ version: 1 })` is an empty library and an empty loaded library starts at member id 1 and loan id 1. Any other version throws `unsupported data version: <version>`.
- `saveFile(library, file)` writes the JSON; `loadFile(file)` reads it back.

## Front-desk commands (`cli.mjs`)

`runCommand(library, line)` returns text and throws on errors.

- `checkout <member> <isbn> <date>` returns the checkout receipt (the ISBN may be hyphenated); `return <loan> <date>` the return receipt; `renew <loan> <date>` the renewal receipt.
- `search <words...>` lists matches as `9780441172719  Dune - Frank Herbert (0/1 on shelf)` (author `unknown` when empty), or `No matches.`.
- `member <member>` is the member summary; `pay <member> <amount> <date>` answers `Paid $1.00. Balance: $0.25`.
- `help` and an empty line return `HELP`, which lists one command per line: `checkout <member> <isbn> <date>`, `return <loan> <date>`, `renew <loan> <date>`, `search <words...>`, `member <member>`, `pay <member> <amount> <date>`, `help`.
- Too few arguments throw `usage: <command line from HELP>` (e.g. `usage: return <loan> <date>`); a loan id that is not a positive integer throws `invalid loan id: <arg>`; an unknown command throws `unknown command: <cmd>`.
