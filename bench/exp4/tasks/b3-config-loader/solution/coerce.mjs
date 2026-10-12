const TRUE = ['true', 'yes', 'on'];
const FALSE = ['false', 'no', 'off'];

/** Turn a raw string value into a boolean, a number or (otherwise) the string itself. */
export function coerce(value) {
  const lower = value.toLowerCase();
  if (TRUE.includes(lower)) return true;
  if (FALSE.includes(lower)) return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}
