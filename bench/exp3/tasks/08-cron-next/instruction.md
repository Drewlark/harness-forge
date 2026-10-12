Implement `nextCron(expression, after)` in `cron.mjs`. It takes a cron expression and a `Date`, and returns a `Date`: the earliest time matching the expression that is strictly after `after`. All times are UTC (use the `getUTC*` methods and `Date.UTC`).

**Expression.** Exactly five fields separated by whitespace (leading and trailing whitespace is ignored): minute (0-59), hour (0-23), day of month (1-31), month (1-12) and day of week (0-6, where 0 is Sunday). Each field is a comma-separated list of items, and each item is one of:

- `*`: every value of the field;
- `N`: a single value;
- `A-B`: every value from A to B inclusive (`9-17` in the hour field is 9 through 17);
- `*/S` or `A-B/S`: every S-th value of the range, starting at its first value. `*/15` in the minute field is 0, 15, 30, 45; `5-30/10` is 5, 15, 25; `*/10` in the day-of-month field is 1, 11, 21, 31.

A list combines its items: `1-3,7` is 1, 2, 3 and 7.

**Matching.** A time matches when its minute, hour and month are in their fields and its day matches. The day rule: if both the day-of-month and the day-of-week fields are restricted (a field is restricted unless it is exactly `*`), a day matches when EITHER field matches, so `0 0 13 * 5` runs on every 13th and on every Friday. Otherwise only the restricted field, if any, decides.

**Result.** The result has zero seconds and milliseconds and is strictly later than `after`: `nextCron('30 9 * * *', new Date('2026-03-10T09:30:00Z'))` is `2026-03-11T09:30:00Z`, while from `2026-03-10T09:29:59Z` it is `2026-03-10T09:30:00Z`. Months have their real lengths, including leap years: `0 0 31 * *` skips 30-day months and `0 0 29 2 *` only runs in leap years. If nothing matches within 10 years after `after` (for example `0 0 30 2 *`), return `null`.

**Errors.** A wrong number of fields, or an item that does not follow the syntax above (`abc`, `1,,2`, `5-`, `5/2`), throws a `SyntaxError`. A value outside the field's range (`60` as minute, `0` as day of month, `7` as day of week), a range whose start is greater than its end (`5-2`), or a step of `0` throws a `RangeError`.

Run `node test.mjs` to check your work.
