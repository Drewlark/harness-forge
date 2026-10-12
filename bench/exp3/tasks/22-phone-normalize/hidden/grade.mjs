import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

/** Asserts normalizePhone(input, country) throws a PhoneError with the given code. */
function fails(mod, input, country, code) {
  assert.throws(
    () => mod.normalizePhone(input, country),
    (err) => err instanceof mod.PhoneError && err instanceof Error && err.code === code,
    `normalizePhone(${JSON.stringify(input)}, ${JSON.stringify(country)}) should throw PhoneError ${code}`,
  );
}
const e164 = (mod, input, country) => mod.normalizePhone(input, country).e164;

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'phone.mjs')).href),
  behaviors: {
    core: (mod) => {
      assert.deepEqual(mod.normalizePhone('+44 20 7946 0018'), { e164: '+442079460018', ext: null });
      assert.deepEqual(mod.normalizePhone('415 555 2671', 'US'), { e164: '+14155552671', ext: null });
      assert.equal(e164(mod, '+1 415 555 2671', 'GB'), '+14155552671');
      assert.equal(e164(mod, '+49 30 12345678'), '+493012345678');
    },
    formatting: (mod) => {
      assert.equal(e164(mod, '(415) 555-2671', 'US'), '+14155552671');
      assert.equal(e164(mod, '415.555.2671', 'US'), '+14155552671');
      assert.equal(e164(mod, '+33 1/23/45/67/89'), '+33123456789');
      assert.equal(e164(mod, '+49-30-1234-5678'), '+493012345678');
    },
    'intl-prefix': (mod) => {
      assert.equal(e164(mod, '0049 30 12345678'), '+493012345678');
      assert.equal(e164(mod, '0049 30 12345678', 'DE'), '+493012345678');
      assert.equal(e164(mod, '001 415 555 2671', 'GB'), '+14155552671');
      assert.equal(e164(mod, '0033 1 23 45 67 89', 'GB'), '+33123456789');
    },
    'trunk-prefix': (mod) => {
      assert.equal(e164(mod, '020 7946 0018', 'GB'), '+442079460018');
      assert.equal(e164(mod, '+44 (0)20 7946 0018'), '+442079460018');
      assert.equal(e164(mod, '030 12345678', 'DE'), '+493012345678');
      assert.equal(e164(mod, '+33 (0)1 23 45 67 89'), '+33123456789');
      assert.equal(e164(mod, '01 23 45 67 89', 'FR'), '+33123456789');
      assert.equal(e164(mod, '012 345 6789', 'US'), '+10123456789');
    },
    extension: (mod) => {
      assert.deepEqual(mod.normalizePhone('020 7946 0018 ext. 42', 'GB'), { e164: '+442079460018', ext: '42' });
      assert.deepEqual(mod.normalizePhone('+1 415 555 2671 x7'), { e164: '+14155552671', ext: '7' });
      assert.equal(mod.normalizePhone('+1 415 555 2671 EXT 123').ext, '123');
      assert.equal(mod.normalizePhone('+1 415 555 2671 X 0042').ext, '0042');
      assert.equal(mod.normalizePhone('+1 415 555 2671#9').ext, '9');
      for (const bad of ['+1 415 555 2671 ext', '+1 415 555 2671 x 1234567', '+1 415 555 2671 ext 12a']) fails(mod, bad, 'US', 'BAD_EXTENSION');
    },
    length: (mod) => {
      assert.equal(e164(mod, '0301 2345 6789', 'DE'), '+4930123456789');
      fails(mod, '415 555 267', 'US', 'BAD_LENGTH');
      fails(mod, '1 415 555 2671', 'US', 'BAD_LENGTH');
      fails(mod, '020 7946 001', 'GB', 'BAD_LENGTH');
      fails(mod, '+49 30 1234567', undefined, 'BAD_LENGTH');
      fails(mod, '+33 1 23 45 67 890', undefined, 'BAD_LENGTH');
    },
    'unknown-country': (mod) => {
      fails(mod, '415 555 2671', undefined, 'UNKNOWN_COUNTRY');
      fails(mod, '415 555 2671', 'XX', 'UNKNOWN_COUNTRY');
      fails(mod, '495 123 4567', 'RU', 'UNKNOWN_COUNTRY');
      fails(mod, '+7 495 123 4567', 'US', 'UNKNOWN_COUNTRY');
    },
    'invalid-chars': (mod) => {
      for (const bad of ['', '   ', '415 555 abc 2671', '44+20 7946 0018', '++44 20 7946 0018', '+', '415_555_2671']) fails(mod, bad, 'US', 'INVALID_CHARS');
    },
  },
});
