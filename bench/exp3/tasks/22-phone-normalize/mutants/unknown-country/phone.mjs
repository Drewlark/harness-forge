export class PhoneError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'PhoneError';
    this.code = code;
  }
}

const COUNTRIES = {
  US: { code: '1', trunk: null, lengths: [10] },
  GB: { code: '44', trunk: '0', lengths: [10] },
  DE: { code: '49', trunk: '0', lengths: [10, 11] },
  FR: { code: '33', trunk: '0', lengths: [9] },
};

export function normalizePhone(input, defaultCountry) {
  if (typeof input !== 'string') throw new PhoneError('INVALID_CHARS', 'input must be a string');
  let text = input;
  let ext = null;

  const marker = /ext\.?|x|#/i.exec(text);
  if (marker) {
    ext = text.slice(marker.index + marker[0].length).trim();
    text = text.slice(0, marker.index);
    if (!/^\d{1,6}$/.test(ext)) throw new PhoneError('BAD_EXTENSION', `bad extension in ${JSON.stringify(input)}`);
  }

  const compact = text.replace(/[ \-./()]/g, '');
  if (!/^\+?\d+$/.test(compact)) throw new PhoneError('INVALID_CHARS', `not a phone number: ${JSON.stringify(input)}`);

  let country;
  let national;
  const intl = compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : null;
  if (intl !== null) {
    country = Object.values(COUNTRIES).find((c) => intl.startsWith(c.code));
    if (!country) throw new PhoneError('UNKNOWN_COUNTRY', `unknown country code in ${JSON.stringify(input)}`);
    national = intl.slice(country.code.length);
  } else {
    country = Object.hasOwn(COUNTRIES, defaultCountry ?? 'US') ? COUNTRIES[defaultCountry ?? 'US'] : undefined;
    if (!country) throw new PhoneError('UNKNOWN_COUNTRY', `unsupported default country ${JSON.stringify(defaultCountry)}`);
    national = compact;
  }

  if (country.trunk && national.startsWith(country.trunk)) national = national.slice(country.trunk.length);
  if (!country.lengths.includes(national.length)) {
    throw new PhoneError('BAD_LENGTH', `wrong number of digits in ${JSON.stringify(input)}`);
  }
  return { e164: `+${country.code}${national}`, ext };
}
