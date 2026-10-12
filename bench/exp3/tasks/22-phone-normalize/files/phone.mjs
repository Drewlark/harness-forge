export class PhoneError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'PhoneError';
    this.code = code;
  }
}

export function normalizePhone(input, defaultCountry) {
  throw new Error('not implemented');
}
