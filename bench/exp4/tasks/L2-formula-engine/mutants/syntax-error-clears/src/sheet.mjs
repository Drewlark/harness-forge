/**
 * A sheet of cells. Each cell holds a number, a text, a boolean or a formula (input starting with
 * `=`). Formula values are kept up to date when something changes: `set` recalculates the cell and
 * everything that depends on it, once each, in dependency order; reading never evaluates.
 *
 *   const sheet = new Sheet();
 *   sheet.set('A1', '2');
 *   sheet.set('A2', '=A1*10');
 *   sheet.get('A2');       // 20
 *   sheet.display('A2');   // '20'
 *   sheet.input('A2');     // '=A1*10'
 */
import { ErrorValue, FormulaError, SheetError, isError } from './errors.mjs';
import { evaluate, rangeCells, referencedCells, referencedNames } from './evaluator.mjs';
import { parse, refNode } from './parser.mjs';
import { printFormula } from './printer.mjs';
import { formatAbsRef, parseAbsRef } from './refs-abs.mjs';
import { compareRefs, formatRange, formatRef, isRef, normRef, parseRange, parseRef } from './refs.mjs';
import { RangeValue, formatNumber, parseNumber, toText } from './values.mjs';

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

function sameValue(a, b) {
  if (isError(a) || isError(b)) return isError(a) && isError(b) && a.code === b.code;
  return a === b || (a === null && b === undefined) || (a === undefined && b === null);
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/;

/** Moves the references of a formula AST by (dc, dr), keeping `$` parts. Throws SheetError off the sheet. */
function shiftAst(node, dc, dr) {
  const move = (text) => {
    const r = parseAbsRef(text);
    const col = r.absCol ? r.col : r.col + dc;
    const row = r.absRow ? r.row : r.row + dr;
    if (col < 0 || row < 0) throw new SheetError(`copy moves ${text} off the sheet`);
    return refNode(formatAbsRef({ ...r, col, row }));
  };
  switch (node.type) {
    case 'ref':
      return move(node.text ?? node.ref);
    case 'range': {
      const from = move(node.fromText ?? node.from);
      const to = move(node.toText ?? node.to);
      return { type: 'range', from: from.ref, to: to.ref, fromText: from.text, toText: to.text };
    }
    case 'unary':
      return { ...node, arg: shiftAst(node.arg, dc, dr) };
    case 'percent':
      return { ...node, arg: shiftAst(node.arg, dc, dr) };
    case 'binary':
      return { ...node, left: shiftAst(node.left, dc, dr), right: shiftAst(node.right, dc, dr) };
    case 'call':
      return { ...node, args: node.args.map((a) => shiftAst(a, dc, dr)) };
    default:
      return node;
  }
}

export class Sheet {
  #cells = new Map(); // ref -> { kind: 'value', value } | { kind: 'formula', ast, deps: Set, names: Set }
  #values = new Map(); // ref -> computed value of a formula cell
  #dependents = new Map(); // ref -> Set of formula cells referring to it directly
  #nameUsers = new Map(); // NAME -> Set of formula cells using it
  #names = new Map(); // NAME -> { name, node, target }
  #listeners = [];
  /** How many times a formula cell has been evaluated. */
  evaluations = 0;

  /** Sets a cell from user input (a string as typed, a number, a boolean, or '' / null to clear). */
  set(ref, input) {
    const key = normRef(ref);
    let content;
    try {
      content = parseInput(input);
    } catch (err) {
      // A cell whose formula does not parse is left empty.
      this.#put(key, null);
      throw err;
    }
    this.#put(key, content);
  }

  clear(ref) {
    this.set(ref, null);
  }

  /** Copies a cell's content, moving the relative references of a formula. */
  copy(from, to) {
    const src = normRef(from);
    const dst = normRef(to);
    const cell = this.#cells.get(src);
    let content = null;
    if (cell?.kind === 'value') content = { kind: 'value', value: cell.value };
    if (cell?.kind === 'formula') {
      const a = parseRef(src);
      const b = parseRef(dst);
      content = { kind: 'formula', ast: shiftAst(cell.ast, b.col - a.col, b.row - a.row) };
    }
    this.#put(dst, content);
  }

  /** Names a cell or range. */
  define(name, target) {
    if (typeof name !== 'string' || !NAME_RE.test(name) || isRef(name) || /^(true|false)$/i.test(name)) throw new SheetError(`bad name: ${String(name)}`);
    if (typeof target !== 'string') throw new SheetError(`bad target: ${String(target)}`);
    let node;
    let text;
    if (target.includes(':')) {
      const r = parseRange(target);
      text = formatRange(r);
      const [from, to] = text.split(':');
      node = { type: 'range', from, to };
    } else {
      text = normRef(target);
      node = { type: 'ref', ref: text };
    }
    const upper = name.toUpperCase();
    const before = this.#snapshot();
    this.#names.set(upper, { name, node, target: text });
    const users = [...(this.#nameUsers.get(upper) ?? [])];
    for (const user of users) this.#link(user);
    const touched = this.#recalc(users);
    this.#notify(before, touched);
  }

  names() {
    return [...this.#names.values()].map((n) => [n.name, n.target]).sort((a, b) => (a[0].toLowerCase() < b[0].toLowerCase() ? -1 : a[0].toLowerCase() > b[0].toLowerCase() ? 1 : 0));
  }

  onChange(listener) {
    const entry = { listener };
    this.#listeners.push(entry);
    return () => {
      this.#listeners = this.#listeners.filter((e) => e !== entry);
    };
  }

  /** The cell's value: a number, string, boolean, ErrorValue, or null when empty. */
  get(ref) {
    return this.#read(normRef(ref));
  }

  #read(key) {
    const cell = this.#cells.get(key);
    if (!cell) return null;
    if (cell.kind === 'value') return cell.value;
    return this.#values.get(key);
  }

  #context() {
    return {
      cell: (ref) => this.#read(ref),
      name: (name) => this.#names.get(name.toUpperCase())?.node,
    };
  }

  /** The cells a formula cell depends on directly, names resolved. */
  #depsOf(ast) {
    const deps = new Set(referencedCells(ast));
    for (const n of referencedNames(ast)) {
      const def = this.#names.get(n);
      if (!def) continue;
      if (def.node.type === 'ref') deps.add(def.node.ref);
      else for (const r of rangeCells(def.node)) deps.add(r);
    }
    return deps;
  }

  #unlink(key) {
    const cell = this.#cells.get(key);
    if (cell?.kind !== 'formula' || !cell.deps) return;
    for (const d of cell.deps) this.#dependents.get(d)?.delete(key);
    for (const n of cell.names) this.#nameUsers.get(n)?.delete(key);
  }

  #link(key) {
    this.#unlink(key);
    const cell = this.#cells.get(key);
    cell.deps = this.#depsOf(cell.ast);
    cell.names = new Set(referencedNames(cell.ast));
    for (const d of cell.deps) {
      if (!this.#dependents.has(d)) this.#dependents.set(d, new Set());
      this.#dependents.get(d).add(key);
    }
    for (const n of cell.names) {
      if (!this.#nameUsers.has(n)) this.#nameUsers.set(n, new Set());
      this.#nameUsers.get(n).add(key);
    }
  }

  #put(key, content) {
    const before = this.#snapshot();
    this.#unlink(key);
    this.#values.delete(key);
    if (content === null) this.#cells.delete(key);
    else this.#cells.set(key, content);
    if (content?.kind === 'formula') this.#link(key);
    const touched = this.#recalc([key]);
    this.#notify(before, [key, ...touched]);
  }

  /** The current values of every cell, for change detection. */
  #snapshot() {
    if (this.#listeners.length === 0) return null;
    const snap = new Map();
    for (const key of this.#cells.keys()) snap.set(key, this.#read(key));
    return snap;
  }

  #notify(before, touched) {
    if (!before) return;
    const changed = [...new Set(touched)].filter((key) => !sameValue(before.get(key) ?? null, this.#read(key) ?? null)).sort(compareRefs);
    if (changed.length === 0) return;
    for (const { listener } of [...this.#listeners]) listener(changed);
  }

  /**
   * Re-evaluates the formula cells among `seeds` and every formula cell depending on them, each once,
   * in dependency order; cells in a cycle get #CYCLE!. Returns the cells recalculated.
   */
  #recalc(seeds) {
    const affected = new Set();
    const stack = [...seeds];
    while (stack.length) {
      const key = stack.pop();
      if (affected.has(key)) continue;
      affected.add(key);
      for (const d of this.#dependents.get(key) ?? []) stack.push(d);
    }
    const formulas = [...affected].filter((k) => this.#cells.get(k)?.kind === 'formula');
    const inSet = new Set(formulas);
    // Tarjan's strongly connected components over "depends on" edges; components come out
    // dependencies first.
    let index = 0;
    const idx = new Map();
    const low = new Map();
    const onStack = new Set();
    const st = [];
    const order = [];
    const strong = (v) => {
      idx.set(v, index);
      low.set(v, index);
      index++;
      st.push(v);
      onStack.add(v);
      for (const w of this.#cells.get(v).deps) {
        if (!inSet.has(w)) continue;
        if (!idx.has(w)) {
          strong(w);
          low.set(v, Math.min(low.get(v), low.get(w)));
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
      }
      if (low.get(v) === idx.get(v)) {
        const comp = [];
        let w;
        do {
          w = st.pop();
          onStack.delete(w);
          comp.push(w);
        } while (w !== v);
        order.push(comp);
      }
    };
    for (const f of formulas.sort(compareRefs)) if (!idx.has(f)) strong(f);
    for (const comp of order) {
      const cyclic = comp.length > 1 || this.#cells.get(comp[0]).deps.has(comp[0]);
      if (cyclic) {
        for (const k of comp) this.#values.set(k, new ErrorValue('#CYCLE!'));
        continue;
      }
      this.#values.set(comp[0], this.#evaluateCell(comp[0]));
    }
    return [...affected];
  }

  #evaluateCell(key) {
    this.evaluations++;
    return this.#finish(() => evaluate(this.#cells.get(key).ast, this.#context()), false);
  }

  #finish(run, allowRange) {
    try {
      const v = run();
      if (v === null || v === undefined) return 0;
      if (v instanceof RangeValue && !allowRange) return new ErrorValue('#VALUE!');
      return v;
    } catch (err) {
      if (err instanceof FormulaError) return new ErrorValue(err.code);
      throw err;
    }
  }

  /** Evaluates formula text (with or without `=`) against the sheet without storing it. */
  evaluate(text) {
    const ast = parse(text.startsWith('=') ? text.slice(1) : text);
    return this.#finish(() => evaluate(ast, this.#context()), true);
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

  /** The value as text: '' for empty, TRUE/FALSE, numbers to 10 significant digits, error codes. */
  display(ref) {
    const v = this.get(ref);
    if (v === null) return '';
    if (isError(v)) return v.code;
    if (typeof v === 'number') return formatNumber(v);
    return toText(v);
  }

  isFormula(ref) {
    return this.#cells.get(normRef(ref))?.kind === 'formula';
  }

  /** The cells a formula cell refers to directly, sorted. */
  precedents(ref) {
    const cell = this.#cells.get(normRef(ref));
    return cell?.kind === 'formula' ? [...cell.deps].sort(compareRefs) : [];
  }

  /** The formula cells referring directly to a cell, sorted. */
  dependents(ref) {
    return [...(this.#dependents.get(normRef(ref)) ?? [])].sort(compareRefs);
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

  /** The display texts of a range (default: the used range) as CSV. */
  toCSV(rangeText) {
    const text = rangeText ?? this.usedRange();
    if (!text) return '';
    const r = parseRange(text);
    const quote = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    let out = '';
    for (let row = r.top; row <= r.bottom; row++) {
      const fields = [];
      for (let col = r.left; col <= r.right; col++) fields.push(quote(this.display(formatRef({ col, row }))));
      out += fields.join(',') + '\n';
    }
    return out;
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
