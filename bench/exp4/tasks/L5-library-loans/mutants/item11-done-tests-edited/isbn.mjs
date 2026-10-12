// ISBN-13 handling. Books are keyed by their ISBN without hyphens or spaces.

/** The check digit (0-9) for the first twelve digits of an ISBN-13. */
export function isbnCheckDigit(first12) {
  if (!/^\d{12}$/.test(first12)) throw new Error(`need twelve digits: ${first12}`);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

/** '978-0-261-10334-4' -> '9780261103344'. Throws `invalid isbn: <raw>` when it is not 13 digits. */
export function normalizeIsbn(raw) {
  if (typeof raw !== 'string') throw new Error(`invalid isbn: ${raw}`);
  const digits = raw.replace(/[-\s]/g, '');
  if (!/^\d{13}$/.test(digits)) throw new Error(`invalid isbn: ${raw}`);
  if (isbnCheckDigit(digits.slice(0, 12)) !== Number(digits[12])) throw new Error(`invalid isbn: ${raw}`);
  return digits;
}

/** '9780261103344' -> '978-0261103344' (prefix split only; full hyphenation needs registration tables). */
export function displayIsbn(isbn) {
  return `${isbn.slice(0, 3)}-${isbn.slice(3)}`;
}
