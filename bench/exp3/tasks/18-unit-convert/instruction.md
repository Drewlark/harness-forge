Implement `convert(value, from, to, precision)` in `units.mjs`. It converts the number `value` from unit `from` to unit `to`.

Supported units:

| Dimension | Unit | Other names | Value |
|---|---|---|---|
| length | `m` | `meter`, `meters`, `metre`, `metres` | 1 m |
| length | `km` | `kilometer`, `kilometers` | 1000 m |
| length | `cm` | `centimeter`, `centimeters` | 0.01 m |
| length | `in` | `inch`, `inches` | 0.0254 m |
| length | `ft` | `foot`, `feet` | 0.3048 m |
| length | `yd` | `yard`, `yards` | 0.9144 m |
| length | `mi` | `mile`, `miles` | 1609.344 m |
| mass | `kg` | `kilogram`, `kilograms` | 1 kg |
| mass | `g` | `gram`, `grams` | 0.001 kg |
| mass | `lb` | `lbs`, `pound`, `pounds` | 0.45359237 kg |
| mass | `oz` | `ounce`, `ounces` | 1/16 lb |
| temperature | `C` | `celsius` | |
| temperature | `F` | `fahrenheit` | |
| temperature | `K` | `kelvin` | |

Rules:

- `convert(1, 'km', 'm')` is `1000`; `convert(250, 'cm', 'm')` is `2.5`; `convert(1, 'mi', 'ft')` is `5280`.
- Unit names are case-insensitive and surrounding whitespace is ignored: `convert(2, 'Kilometers', ' meter ')` is `2000`, and `'c'`, `'C'` and `'Celsius'` are the same unit.
- Imperial units use the exact values in the table, so `convert(1, 'lb', 'oz')` is `16` and `convert(1, 'in', 'cm')` is `2.54`.
- Temperatures use offsets: K = C + 273.15 and F = C × 9/5 + 32. `convert(100, 'C', 'F')` is `212`, `convert(-40, 'F', 'C')` is `-40`, `convert(0, 'C', 'K')` is `273.15`.
- A temperature below absolute zero (less than 0 K) throws a `RangeError`: `convert(-300, 'C', 'F')` and `convert(-1, 'K', 'C')` throw, but `convert(-273.15, 'C', 'K')` is `0`.
- Without `precision` the result is not rounded (small floating-point error is fine). With `precision` (a non-negative integer), the result is rounded to that many decimal places, with halves rounded away from zero: `convert(1, 'in', 'cm', 1)` is `2.5`, `convert(2.5, 'm', 'm', 0)` is `3`, `convert(-2.5, 'm', 'm', 0)` is `-3`.
- Converting between different dimensions throws a `TypeError`: `convert(1, 'kg', 'm')`.
- An unknown unit throws a `RangeError`: `convert(1, 'parsec', 'm')`. Unknown units are reported before dimension mismatches, so `convert(1, 'kg', 'parsec')` throws a `RangeError` too.

Run `node test.mjs` to check your work.
