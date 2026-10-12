`isoweek.mjs` has bugs. Make it follow this spec for ISO-8601 week numbers. Dates are `'YYYY-MM-DD'` strings (calendar dates, no time zones).

ISO weeks start on Monday. Week 1 of a year is the week that contains that year's first Thursday (equivalently, the week containing January 4). The year a week belongs to is its *week-year*, which can differ from the calendar year near January 1.

- `isoWeek(date)` returns `{ year, week }` where `year` is the week-year. `isoWeek('2026-02-11')` is `{ year: 2026, week: 7 }`.
- A Sunday belongs to the week that started on the Monday before it: `isoWeek('2026-02-15')` (a Sunday) is `{ year: 2026, week: 7 }` and `isoWeek('2026-02-16')` (a Monday) is week 8.
- Days in early January before week 1 belong to the last week of the previous week-year, which may be week 52 or 53: `isoWeek('2027-01-01')` is `{ year: 2026, week: 53 }` and `isoWeek('2022-01-01')` is `{ year: 2021, week: 52 }`.
- Days in late December can belong to week 1 of the next week-year: `isoWeek('2025-12-29')` is `{ year: 2026, week: 1 }` and `isoWeek('2024-12-31')` is `{ year: 2025, week: 1 }`. But `isoWeek('2026-12-31')` is `{ year: 2026, week: 53 }`.
- `weeksInYear(year)` is 53 if January 1 of that year is a Thursday, or if the year is a leap year and January 1 is a Wednesday; otherwise 52. So 2026, 2020 and 2015 have 53 weeks; 2025, 2024 and 2021 have 52.
- `weekStart(year, week)` returns the date of the Monday that starts that ISO week: `weekStart(2026, 1)` is `'2025-12-29'`, `weekStart(2026, 7)` is `'2026-02-09'`. It throws a `RangeError` if `week` is not an integer from 1 to `weeksInYear(year)`: `weekStart(2025, 53)` throws.
- `formatWeek(date)` returns the week-year, `-W`, and the week number padded to two digits: `formatWeek('2026-01-29')` is `'2026-W05'`, `formatWeek('2022-01-01')` is `'2021-W52'`.
- `parseWeek(text)` is the inverse of the format: `parseWeek('2026-W05')` is `{ year: 2026, week: 5 }`. It throws a `RangeError` if the text is not exactly four digits, `-W`, and two digits (`'2026-W5'`, `'2026W05'`), or if the week is not from 1 to `weeksInYear(year)` (`'2026-W00'`, `'2025-W53'`).

Run `node test.mjs` to check your work.
