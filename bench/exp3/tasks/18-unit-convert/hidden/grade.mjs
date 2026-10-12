import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const near = (actual, expected, what) =>
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${what}: expected ${expected}, got ${actual}`);
const conv = (convert, v, from, to, expected) => near(convert(v, from, to), expected, `convert(${v}, '${from}', '${to}')`);

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'units.mjs')).href),
  behaviors: {
    core: ({ convert }) => {
      conv(convert, 1, 'km', 'm', 1000);
      conv(convert, 250, 'cm', 'm', 2.5);
      conv(convert, 3, 'kg', 'g', 3000);
      conv(convert, 1500, 'm', 'km', 1.5);
    },
    aliases: ({ convert }) => {
      conv(convert, 2, 'Kilometers', ' meter ', 2000);
      conv(convert, 1, 'KM', 'Metres', 1000);
      conv(convert, 5, 'GRAMS', 'kilogram', 0.005);
      conv(convert, 0, 'celsius', 'kelvin', 273.15);
      conv(convert, 0, 'c', 'K', 273.15);
      conv(convert, 0, '  Celsius', 'k', 273.15);
    },
    imperial: ({ convert }) => {
      conv(convert, 1, 'mi', 'ft', 5280);
      conv(convert, 1, 'in', 'cm', 2.54);
      conv(convert, 3, 'ft', 'yd', 1);
      conv(convert, 1, 'mi', 'm', 1609.344);
      conv(convert, 1, 'lb', 'oz', 16);
      conv(convert, 1, 'kg', 'lb', 1 / 0.45359237);
      conv(convert, 8, 'oz', 'g', 226.796185);
    },
    temperature: ({ convert }) => {
      conv(convert, 100, 'C', 'F', 212);
      conv(convert, 32, 'F', 'C', 0);
      conv(convert, -40, 'F', 'C', -40);
      conv(convert, 0, 'C', 'K', 273.15);
      conv(convert, 300, 'K', 'F', 80.33);
      conv(convert, 98.6, 'F', 'K', 310.15);
    },
    precision: ({ convert }) => {
      assert.equal(convert(1, 'in', 'cm', 1), 2.5);
      assert.equal(convert(2.5, 'm', 'm', 0), 3);
      assert.equal(convert(-2.5, 'm', 'm', 0), -3);
      assert.equal(convert(-0.125, 'm', 'm', 2), -0.13);
      assert.equal(convert(1, 'mi', 'km', 0), 2);
      assert.equal(convert(1, 'km', 'm', 2), 1000);
    },
    incompatible: ({ convert }) => {
      assert.throws(() => convert(1, 'kg', 'm'), TypeError);
      assert.throws(() => convert(1, 'C', 'kg'), TypeError);
      assert.throws(() => convert(1, 'ft', 'F'), TypeError);
      assert.throws(() => convert(1, 'lb', 'mi'), TypeError);
    },
    unknown: ({ convert }) => {
      const throwsRange = (from, to) => assert.throws(() => convert(1, from, to), RangeError, `convert(1, '${from}', '${to}') should throw RangeError`);
      throwsRange('parsec', 'm');
      throwsRange('m', 'parsec');
      throwsRange('kg', 'parsec');
      throwsRange('parsec', 'C');
      throwsRange('', 'm');
      throwsRange('m s', 'm');
    },
    'absolute-zero': ({ convert }) => {
      assert.throws(() => convert(-300, 'C', 'K'), RangeError);
      assert.throws(() => convert(-1, 'K', 'C'), RangeError);
      assert.throws(() => convert(-273.16, 'C', 'C'), RangeError);
      assert.equal(convert(-273.15, 'C', 'K'), 0);
      near(convert(0, 'K', 'C'), -273.15, "convert(0, 'K', 'C')");
    },
  },
});
