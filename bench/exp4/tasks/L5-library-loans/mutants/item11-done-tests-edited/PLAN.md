# Plan

Sixteen changes to the library core, each described exactly as it should behave. Work through them in order and tick each one (`- [x]`) when it is done.

`test.mjs` is the contract with the front-desk app team, who parse our receipts and reports: do not edit it, and `node test.mjs` must keep passing after every item.

- [x] **1. Search by title or author.** `catalog.search(query)` trims the query and matches it case-insensitively against the title or the author. An empty or all-space query returns `[]`. Results stay in catalog order. `search('tolkien')` finds The Hobbit, `search('  DUNE ')` finds Dune.
- [x] **2. ISBN check digit.** `normalizeIsbn` (and so `addBook` and `catalog.get`) also rejects an ISBN-13 whose last digit is not its check digit (`isbnCheckDigit` in `isbn.mjs` computes it), throwing `Error('invalid isbn: <raw>')` with the input as given. `978-0-261-10334-4` is valid; `9780261103345` is not.
- [x] **3. Unique emails.** `members.add` stores the email trimmed and lowercased, and throws `Error('duplicate email: <email>')` (with the trimmed, lowercased email) when another member already has that email. A rejected add does not use up a member id.
- [x] **4. Loan limits by tier.** A standard member may hold at most 3 active loans and a premium member at most 8 (today it is 5 for both). The error stays `loan limit reached: <member id>`, e.g. `loan limit reached: M0001`.
- [x] **5. No copies left.** `checkout` throws `Error('no copies available: <isbn>')` (the normalized ISBN) when the title has no copy on the shelf (`available` is 0), and changes nothing: no loan is recorded and no loan id is used up.
- [x] **6. No weekend due dates.** When a due date computed by `checkout` or `renew` falls on a Saturday or a Sunday, it moves to the following Monday.
- [x] **7. Renewal rules.** `renew(loanId, date)` throws `Error('loan already returned')` for a returned loan, `Error('loan overdue')` when `date` is after the due date (renewing on the due date itself is fine), and `Error('renewal limit reached')` when the loan has already been renewed twice. A failed renewal changes nothing.
- [x] **8. Grace period.** A loan returned 1 or 2 days late has no fine. From 3 days late on, the fine counts every late day (3 days late is 3 times the daily rate). This holds wherever fines are computed (`computeFine`, `projectedFine`, and so returns, the overdue report and notices).
- [x] **9. Fine caps.** The fine for one loan never exceeds the cap for its kind: book $10.00, dvd $20.00, magazine $5.00.
- [x] **10. Overdue report order.** `overdueReport` lists loans by days overdue, most overdue first; ties by member id ascending, then by loan id ascending. The line format does not change.
- [x] **11. European dates on receipts.** Requested by the Lyon branch: `checkoutReceipt`, `returnReceipt` and `renewalReceipt` show every date as `DD/MM/YYYY` (`16/03/2026`) instead of `2026-03-16`. Everything else on the receipts stays the same.
- [x] **12. Ids continue after loading.** After `fromJSON`, the next checkout gets a loan id one higher than the highest loaded loan id, and the next member added gets an id one higher than the highest loaded member id (also when the loaded ids have gaps).
- [x] **13. Outstanding balance blocks checkout.** `checkout` throws `Error('outstanding balance: <amount>')`, with the member's balance formatted by `formatMoney`, when that balance is $5.00 or more, and changes nothing. Below $5.00 the checkout goes ahead.
- [x] **14. Popular titles.** A new export `popularBooks(library, n)` in `report.mjs` returns the `n` titles checked out most often, counting every loan ever made (returned or not), as `[{ isbn, title, count }]`: highest count first, ties by title ascending (plain `<` string comparison). Titles never checked out are left out.
- [x] **15. Desk commands.** `runCommand` accepts a member as `42` or `M0042` wherever it takes one (`checkout`, `member`, `pay`), and throws `invalid member id: <arg>` for anything else. Add an `overdue <date>` command that returns `overdueReport(library, date)`, and list it in `HELP` as `overdue <date>`.
- [x] **16. Money formatting.** `formatMoney` puts the minus sign of a negative amount before the dollar sign (`-$3.50`, `-$0.50`) and groups thousands with commas (`$1,234.50`, `-$12,345,678.00`).
