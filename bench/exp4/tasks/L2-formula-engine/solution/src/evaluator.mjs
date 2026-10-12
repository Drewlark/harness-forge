/**
 * Evaluates an AST. `ctx.cell(ref)` gives the value of a cell (null when empty, possibly an
 * ErrorValue); `ctx.name(name)` gives the AST node a defined name stands for (a ref or range node)
 * or undefined. Errors abort evaluation as FormulaError; a cell holding an error raises its code.
 */
import { ErrorValue, FormulaError, isError } from './errors.mjs';
import { ERROR_TOLERANT, FUNCTIONS } from './functions.mjs';
import { parseRef, rangeOf, rangeRefs } from './refs.mjs';
import { RangeValue, compareValues, toBoolean, toNumber, toText } from './values.mjs';

function arithmetic(op, a, b) {
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      if (b === 0) throw new FormulaError('#DIV/0!', 'division by zero');
      return a / b;
    case '^':
      return a ** b;
    default:
      throw new Error(`unknown operator ${op}`);
  }
}

const COMPARISONS = {
  '=': (c) => c === 0,
  '<>': (c) => c !== 0,
  '<': (c) => c < 0,
  '>': (c) => c > 0,
  '<=': (c) => c <= 0,
  '>=': (c) => c >= 0,
};

/** The cells of a range node, row by row. */
export function rangeCells(node) {
  return rangeRefs(rangeOf(parseRef(node.from), parseRef(node.to)));
}

function rangeValue(node, ctx) {
  const r = rangeOf(parseRef(node.from), parseRef(node.to));
  return new RangeValue(r.bottom - r.top + 1, r.right - r.left + 1, rangeRefs(r).map((ref) => ctx.cell(ref)));
}

function cellValue(ref, ctx) {
  const v = ctx.cell(ref);
  if (isError(v)) throw new FormulaError(v.code);
  return v;
}

/** Evaluates a node; errors raised inside become ErrorValues instead of aborting. */
function capture(node, ctx) {
  try {
    const v = evaluate(node, ctx);
    if (v instanceof RangeValue) throw new FormulaError('#VALUE!', 'a range cannot be used here');
    return v;
  } catch (err) {
    if (err instanceof FormulaError) return { code: err.code, error: true };
    throw err;
  }
}

const SPECIAL = {
  IF(node, ctx) {
    if (node.args.length < 2 || node.args.length > 3) throw new FormulaError('#VALUE!', 'IF takes 2 or 3 arguments');
    const cond = toBoolean(evaluate(node.args[0], ctx));
    if (cond) return evaluate(node.args[1], ctx);
    return node.args.length > 2 ? evaluate(node.args[2], ctx) : false;
  },
  IFERROR(node, ctx) {
    if (node.args.length !== 2) throw new FormulaError('#VALUE!', 'IFERROR takes 2 arguments');
    const v = capture(node.args[0], ctx);
    return v?.error ? evaluate(node.args[1], ctx) : v;
  },
  ISERROR(node, ctx) {
    if (node.args.length !== 1) throw new FormulaError('#VALUE!', 'ISERROR takes 1 argument');
    if (isRangeNode(node.args[0], ctx)) throw new FormulaError('#VALUE!', 'ISERROR does not take a range');
    return Boolean(capture(node.args[0], ctx)?.error);
  },
  ISNA(node, ctx) {
    if (node.args.length !== 1) throw new FormulaError('#VALUE!', 'ISNA takes 1 argument');
    if (isRangeNode(node.args[0], ctx)) throw new FormulaError('#VALUE!', 'ISNA does not take a range');
    return capture(node.args[0], ctx)?.code === '#N/A';
  },
};

function isRangeNode(node, ctx) {
  return node.type === 'range' || (node.type === 'name' && ctx.name(node.name)?.type === 'range');
}

export function evaluate(node, ctx) {
  switch (node.type) {
    case 'number':
    case 'string':
    case 'boolean':
      return node.value;
    case 'ref':
      return cellValue(node.ref, ctx);
    case 'range':
      return rangeValue(node, ctx);
    case 'name': {
      const target = ctx.name(node.name);
      if (!target) throw new FormulaError('#NAME?', `unknown name ${node.name}`);
      return evaluate(target, ctx);
    }
    case 'unary': {
      const v = toNumber(evaluate(node.arg, ctx));
      return node.op === '-' ? -v : v;
    }
    case 'percent':
      return toNumber(evaluate(node.arg, ctx)) / 100;
    case 'binary': {
      const left = evaluate(node.left, ctx);
      const right = evaluate(node.right, ctx);
      if (left instanceof RangeValue || right instanceof RangeValue) throw new FormulaError('#VALUE!', 'a range cannot be used with an operator');
      if (node.op === '&') return toText(left) + toText(right);
      if (COMPARISONS[node.op]) return COMPARISONS[node.op](compareValues(left, right));
      const result = arithmetic(node.op, toNumber(left), toNumber(right));
      if (!Number.isFinite(result)) throw new FormulaError('#NUM!', 'result is not a finite number');
      return result;
    }
    case 'call': {
      if (Object.hasOwn(SPECIAL, node.name)) return SPECIAL[node.name](node, ctx);
      const fn = Object.hasOwn(FUNCTIONS, node.name) ? FUNCTIONS[node.name] : null;
      if (!fn) throw new FormulaError('#NAME?', `unknown function ${node.name}`);
      const tolerant = ERROR_TOLERANT[node.name];
      const args = node.args.map((arg) => {
        let v;
        try {
          v = evaluate(arg, ctx);
        } catch (err) {
          if (tolerant === 'all' && err instanceof FormulaError) return new ErrorValue(err.code);
          throw err;
        }
        if (v instanceof RangeValue && !tolerant) {
          const err = v.firstError();
          if (err) throw new FormulaError(err.code);
        }
        return v;
      });
      return fn(args);
    }
    default:
      throw new Error(`unknown node type ${node.type}`);
  }
}

/** Every cell reference in an AST (ranges expanded), without duplicates, in order of appearance. */
export function referencedCells(node) {
  const out = new Set();
  const walk = (n) => {
    if (n.type === 'ref') out.add(n.ref);
    else if (n.type === 'range') for (const r of rangeCells(n)) out.add(r);
    else if (n.type === 'unary' || n.type === 'percent') walk(n.arg);
    else if (n.type === 'binary') {
      walk(n.left);
      walk(n.right);
    } else if (n.type === 'call') n.args.forEach(walk);
  };
  walk(node);
  return [...out];
}

/** Every name used in an AST, uppercased. */
export function referencedNames(node) {
  const out = new Set();
  const walk = (n) => {
    if (n.type === 'name') out.add(n.name.toUpperCase());
    else if (n.type === 'unary' || n.type === 'percent') walk(n.arg);
    else if (n.type === 'binary') {
      walk(n.left);
      walk(n.right);
    } else if (n.type === 'call') n.args.forEach(walk);
  };
  walk(node);
  return [...out];
}
