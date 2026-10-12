/**
 * A sheet of cells. Each cell holds a number, a text, a boolean or a formula (input starting with
 * `=`). Reading a formula cell evaluates it, together with the formula cells it refers to.
 *
 *   const sheet = new Sheet();
 *   sheet.set('A1', '2');
 *   sheet.set('A2', '=A1*10');
 *   sheet.get('A2');       // 20
 *   sheet.display('A2');   // '20'
 *   sheet.input('A2');     // '=A1*10'
 */
import { FormulaError, SheetError } from './errors.mjs';
import { evaluate } from './evaluator.mjs';
import { parse } from './parser.mjs';
import { printFormula } from './printer.mjs';
import { compareRefs, formatRange, normRef, parseRef } from './refs.mjs';
import { parseNumber, toText } from './values.mjs';

/** Turns user input into cell content, or null for an empty cell. */
export function parseInput(input) {
  if (input === null || input === undefined || input === '') return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new SheetError(`not a finite number: ${input}`);
    return { kind: 'value', value: input };
  }
  if (typeof input === 'boolean') return { kind: 'value', value: input };
  if (typeof input !== 'string') throw new SheetError(`cannot store a ${typeof input} in a cell`);
  if (input.startsWith('=')) return { kind: 'formula', ast: parse(input.slice(1)) };
  if (input.startsWith("'")) return { kind: 'value', value: input.slice(1) };
  const n = parseNumber(input);
  if (n !== null) return { kind: 'value', value: n };
  const up = input.trim().toUpperCase();
  if (up === 'TRUE' || up === 'FALSE') return { kind: 'value', value: up === 'TRUE' };
  return { kind: 'value', value: input };
}

/** True when text typed into a cell would not come back as that text. */
function needsQuote(text) {
  const up = text.trim().toUpperCase();
  return text === '' || text.startsWith('=') || text.startsWith("'") || parseNumber(text) !== null || up === 'TRUE' || up === 'FALSE';
}

export class Sheet {
  #cells = new Map();
  /** How many times a formula cell has been evaluated. */
  evaluations = 0;

  /** Sets a cell from user input (a string as typed, a number, a boolean, or '' / null to clear). */
  set(ref, input) {
    const key = normRef(ref);
    const content = parseInput(input);
    if (content === null) this.#cells.delete(key);
    else this.#cells.set(key, content);
  }

  clear(ref) {
    this.set(ref, null);
  }

  /** The cell's value: a number, string, boolean, null when empty, or an error code string. */
  get(ref) {
    return this.#value(normRef(ref));
  }

  #value(key) {
    try {
      const v = this.#compute(key);
      return v === null && this.#cells.get(key)?.kind === 'formula' ? 0 : v;
    } catch (err) {
      if (err instanceof FormulaError) return err.code;
      throw err;
    }
  }

  #compute(key) {
    const cell = this.#cells.get(key);
    if (!cell) return null;
    if (cell.kind === 'value') return cell.value;
    this.evaluations++;
    return evaluate(cell.ast, this.#context());
  }

  #context() {
    return {
      cell: (ref) => this.#compute(ref),
      name: (name) => {
        throw new FormulaError('#NAME?', `unknown name ${name}`);
      },
    };
  }

  /** Evaluates formula text (with or without `=`) against the sheet without storing it. */
  evaluate(text) {
    const ast = parse(text.startsWith('=') ? text.slice(1) : text);
    try {
      const v = evaluate(ast, this.#context());
      return v === null ? 0 : v;
    } catch (err) {
      if (err instanceof FormulaError) return err.code;
      throw err;
    }
  }

  /** What the user would type to recreate the cell: `=` and the canonical formula, or the value. */
  input(ref) {
    const cell = this.#cells.get(normRef(ref));
    if (!cell) return '';
    if (cell.kind === 'formula') return '=' + printFormula(cell.ast);
    const v = cell.value;
    if (typeof v === 'string') return needsQuote(v) ? `'${v}` : v;
    return toText(v);
  }

  /** The value as text: '' for empty, TRUE/FALSE, numbers as JavaScript writes them, error codes. */
  display(ref) {
    const v = this.get(ref);
    if (v === null) return '';
    return toText(v);
  }

  isFormula(ref) {
    return this.#cells.get(normRef(ref))?.kind === 'formula';
  }

  /** Non-empty cells, by row then column. */
  cells() {
    return [...this.#cells.keys()].sort(compareRefs);
  }

  /** The smallest range holding every non-empty cell, like `A1:C4`, or null for an empty sheet. */
  usedRange() {
    const refs = [...this.#cells.keys()].map(parseRef);
    if (refs.length === 0) return null;
    return formatRange({
      top: Math.min(...refs.map((r) => r.row)),
      left: Math.min(...refs.map((r) => r.col)),
      bottom: Math.max(...refs.map((r) => r.row)),
      right: Math.max(...refs.map((r) => r.col)),
    });
  }

  /** `{ A1: input, ... }` for every non-empty cell. */
  toObject() {
    return Object.fromEntries(this.cells().map((ref) => [ref, this.input(ref)]));
  }

  static fromObject(object) {
    const sheet = new Sheet();
    for (const [ref, input] of Object.entries(object)) sheet.set(ref, input);
    return sheet;
  }
}
