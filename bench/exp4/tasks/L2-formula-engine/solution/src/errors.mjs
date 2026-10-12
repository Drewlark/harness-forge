/**
 * Error types.
 *
 * - ErrorValue: a spreadsheet error as a value (`#DIV/0!`, `#N/A`, ...). Cells and `evaluate`
 *   give these; `isError(v)` tells them apart from text.
 * - FormulaError: thrown inside the evaluator to abort with an error code; the sheet turns it into
 *   an ErrorValue.
 * - FormulaSyntaxError: a formula that cannot be parsed. `pos` is the offset in the formula text.
 * - SheetError: misuse of the Sheet API, such as a malformed cell reference.
 */
export const ERROR_CODES = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#CYCLE!'];

export class ErrorValue {
  constructor(code) {
    this.code = code;
  }

  toString() {
    return this.code;
  }
}

export function isError(value) {
  return value instanceof ErrorValue;
}

export class FormulaError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code} ${detail}` : code);
    this.name = 'FormulaError';
    this.code = code;
  }
}

export class FormulaSyntaxError extends Error {
  constructor(message, pos) {
    super(`${message} at position ${pos}`);
    this.name = 'FormulaSyntaxError';
    this.pos = pos;
  }
}

export class SheetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SheetError';
  }
}
