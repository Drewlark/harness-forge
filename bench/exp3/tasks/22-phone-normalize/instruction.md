Implement `normalizePhone(input, defaultCountry)` in `phone.mjs`.

It returns `{ e164, ext }`, where `e164` is the number in E.164 form (`+`, the country code, then the national number, digits only) and `ext` is the extension as a string of digits, or `null` if there is none. Errors throw a `PhoneError` (a class exported from `phone.mjs`, extending `Error`) whose `code` property says what went wrong.

Supported countries:

| country | code | trunk prefix | national number length |
| --- | --- | --- | --- |
| `US` | 1 | none | 10 |
| `GB` | 44 | 0 | 10 |
| `DE` | 49 | 0 | 10 or 11 |
| `FR` | 33 | 0 | 9 |

Steps, in order:

1. **Extension.** If the input contains `ext`, `ext.`, `x` or `#` (case-insensitive), everything after the first such marker is the extension, and only the text before the marker is the phone number. The extension, with surrounding spaces trimmed, must be 1 to 6 digits, otherwise code `'BAD_EXTENSION'`. `'020 7946 0018 EXT. 42'` has `ext: '42'`.
2. **Formatting.** Spaces, `-`, `.`, `/`, `(` and `)` are removed. What is left must be one or more digits, optionally preceded by a single `+` as the very first character. Anything else (a letter, a `+` in any other place, nothing left at all) is code `'INVALID_CHARS'`; nothing is silently dropped.
3. **Country.** A number that starts with `+` or with `00` is international: the digits after the `+` or `00` must start with one of the country codes above, and the rest is the national number. `defaultCountry` is ignored for international numbers. `'0049 30 12345678'` gives `'+493012345678'`. If no country code matches, the code is `'UNKNOWN_COUNTRY'`. Any other number is national and `defaultCountry` (such as `'GB'`) gives its country; a missing or unsupported `defaultCountry` is `'UNKNOWN_COUNTRY'`.
4. **Trunk prefix.** For a country whose trunk prefix is `0`, one leading `0` of the national number is removed. This applies in national form (`'020 7946 0018'` with `'GB'`) and in international form, where it is often written as `(0)` (`'+44 (0)20 7946 0018'`). Both give `'+442079460018'`.
5. **Length.** The national number must have one of the lengths allowed for its country, otherwise code `'BAD_LENGTH'`. For example `'1 415 555 2671'` with `'US'` has 11 digits and is `'BAD_LENGTH'`.

Run `node test.mjs` to check your work.
