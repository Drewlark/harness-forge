import assert from 'node:assert/strict';
import { normalizePhone, PhoneError } from './phone.mjs';

function fails(input, country, code) {
  assert.throws(() => normalizePhone(input, country), (err) => err instanceof PhoneError && err.code === code);
}

assert.deepEqual(normalizePhone('+44 20 7946 0018'), { e164: '+442079460018', ext: null });
assert.deepEqual(normalizePhone('415 555 2671', 'US'), { e164: '+14155552671', ext: null });

assert.equal(normalizePhone('020 7946 0018', 'GB').e164, '+442079460018');
assert.equal(normalizePhone('+44 (0)20 7946 0018').e164, '+442079460018');

fails('415 555 2671', undefined, 'UNKNOWN_COUNTRY');
fails('+7 495 123 4567', 'US', 'UNKNOWN_COUNTRY');

fails('415 555 abc 2671', 'US', 'INVALID_CHARS');
fails('44+20 7946 0018', 'US', 'INVALID_CHARS');
fails('', 'US', 'INVALID_CHARS');

console.log('ok');
