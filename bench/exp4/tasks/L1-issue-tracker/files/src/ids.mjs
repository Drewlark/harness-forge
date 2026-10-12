/** Issue keys look like `ISS-12`: a prefix, a dash and a number. */
import { fail } from './errors.mjs';

export const PREFIX_RE = /^[A-Z][A-Z0-9]*$/;
const KEY_RE = /^([A-Z][A-Z0-9]*)-(\d+)$/;

export function formatKey(prefix, n) {
  return `${prefix}-${n}`;
}

/** Splits a key into its prefix and number. Throws BAD_KEY when it is not a key. */
export function parseKey(key) {
  const m = typeof key === 'string' ? KEY_RE.exec(key) : null;
  if (!m) fail('BAD_KEY', `malformed issue key: ${String(key)}`);
  return { prefix: m[1], n: Number(m[2]) };
}

export function keyNumber(key) {
  return parseKey(key).n;
}

/** Comparator for keys of the same prefix, by number. */
export function compareKeys(a, b) {
  return keyNumber(a) - keyNumber(b);
}

export function checkPrefix(prefix) {
  if (typeof prefix !== 'string' || !PREFIX_RE.test(prefix)) fail('BAD_PREFIX', `bad key prefix: ${String(prefix)}`);
  return prefix;
}
