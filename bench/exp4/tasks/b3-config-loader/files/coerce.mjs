/** Turn a raw string value into a boolean, a number or (otherwise) the string itself. */
export function coerce(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  return value;
}
