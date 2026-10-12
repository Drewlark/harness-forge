/**
 * Error types.
 *
 * - FormulaError: a problem while evaluating a formula, carrying a spreadsheet error code such as
 *   `#DIV/0!`. The evaluator throws it; the sheet catches it and the cell shows the code.
 * - FormulaSyntaxError: a formula that cannot be parsed. `pos` is the offset in the formula text.
 * - SheetError: misuse of the Sheet API, such as a malformed cell reference.
 */
export const ERROR_CODES = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!'];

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
