/**
 * Evaluates an AST. `ctx.cell(ref)` gives the value of a cell (null when empty); `ctx.name(name)`
 * resolves an identifier that is not a reference. Errors are thrown as FormulaError.
 */
import { FormulaError } from './errors.mjs';
import { FUNCTIONS } from './functions.mjs';
import { parseRef, rangeOf, rangeRefs } from './refs.mjs';
import { compareValues, toBoolean, toNumber, toText } from './values.mjs';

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

export function evaluate(node, ctx) {
  switch (node.type) {
    case 'number':
    case 'string':
    case 'boolean':
      return node.value;
    case 'ref':
      return ctx.cell(node.ref);
    case 'range':
      throw new FormulaError('#VALUE!', 'a range can only be a function argument');
    case 'name':
      return ctx.name(node.name);
    case 'unary': {
      const v = toNumber(evaluate(node.arg, ctx));
      return node.op === '-' ? -v : v;
    }
    case 'binary': {
      const left = evaluate(node.left, ctx);
      const right = evaluate(node.right, ctx);
      if (node.op === '&') return toText(left) + toText(right);
      if (COMPARISONS[node.op]) return COMPARISONS[node.op](compareValues(left, right));
      const result = arithmetic(node.op, toNumber(left), toNumber(right));
      if (!Number.isFinite(result)) throw new FormulaError('#NUM!', 'result is not a finite number');
      return result;
    }
    case 'call': {
      if (node.name === 'IF') {
        if (node.args.length < 2 || node.args.length > 3) throw new FormulaError('#VALUE!', 'IF takes 2 or 3 arguments');
        const cond = toBoolean(evaluate(node.args[0], ctx));
        if (cond) return evaluate(node.args[1], ctx);
        return node.args.length > 2 ? evaluate(node.args[2], ctx) : false;
      }
      const fn = Object.hasOwn(FUNCTIONS, node.name) ? FUNCTIONS[node.name] : null;
      if (!fn) throw new FormulaError('#NAME?', `unknown function ${node.name}`);
      const args = node.args.map((arg) => (arg.type === 'range' ? rangeCells(arg).map((ref) => ctx.cell(ref)) : evaluate(arg, ctx)));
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
    else if (n.type === 'unary') walk(n.arg);
    else if (n.type === 'binary') {
      walk(n.left);
      walk(n.right);
    } else if (n.type === 'call') n.args.forEach(walk);
  };
  walk(node);
  return [...out];
}
