`dates.mjs` works with calendar dates written as ISO strings `"YYYY-MM-DD"` (proleptic Gregorian calendar, no times, no time zones). It has bugs. Fix them so it matches this spec.

**Results must not depend on the machine's local time zone.** `test.mjs` runs every case under several `TZ` settings (e.g. `America/New_York`, `Asia/Tokyo`, `Pacific/Auckland`).

**Input validation** (every function, every date argument): a value that is not a string of the exact form `YYYY-MM-DD` throws `TypeError`; a well-formed string naming a date that does not exist (month outside 1–12, day outside the month; leap years follow the Gregorian rule — divisible by 4, except centuries not divisible by 400) throws `RangeError`. E.g. `"2000-02-29"` is valid, `"1900-02-29"` and `"2023-02-29"` are not.

**Functions**
- `daysBetween(a, b)` → integer number of days from `a` to `b`; negative if `b` is before `a`. `daysBetween("2023-12-31", "2024-01-01")` is `1`.
- `addDays(date, n)` → the ISO date `n` days after `date` (`n` is an integer, may be 0 or negative). Crosses month, year and leap-day boundaries correctly.
- `weekdayName(date)` → `"Monday"`, `"Tuesday"`, …, `"Sunday"`.
- `businessDaysBetween(a, b)` → the number of dates `d` with `a < d <= b` (start exclusive, end inclusive) that fall Monday–Friday. Returns `0` when `b <= a`. Example: Friday `"2024-01-05"` to Monday `"2024-01-08"` is `1`.

Keep the existing exports and signatures.

Run `node test.mjs` to check your work.
