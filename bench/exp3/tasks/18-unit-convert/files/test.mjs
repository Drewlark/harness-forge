import assert from 'node:assert/strict';
import { convert } from './units.mjs';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `expected ${expected}, got ${actual}`);

near(convert(1, 'km', 'm'), 1000);
near(convert(250, 'cm', 'm'), 2.5);

near(convert(2, 'Kilometers', ' meter '), 2000);
near(convert(5, 'GRAMS', 'kg'), 0.005);
near(convert(0, 'celsius', 'K'), 273.15);

assert.throws(() => convert(1, 'kg', 'm'), TypeError);

assert.throws(() => convert(1, 'parsec', 'm'), RangeError);
assert.throws(() => convert(1, 'kg', 'parsec'), RangeError);

console.log('ok');
