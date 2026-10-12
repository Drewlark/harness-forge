/**
 * Turns an AST back into canonical formula text (without `=`): no spaces, uppercase references and
 * function names, `$` markers kept, and only the parentheses the precedence rules need.
 * `parse(print(ast))` gives the same AST.
 */
import { BINARY_PRECEDENCE, PERCENT_PRECEDENCE, UNARY_PRECEDENCE } from './parser.mjs';

function precedence(node) {
  if (node.type === 'binary') return BINARY_PRECEDENCE[node.op];
  if (node.type === 'unary') return UNARY_PRECEDENCE;
  if (node.type === 'percent') return PERCENT_PRECEDENCE;
  return 100;
}

function wrap(node, needParens) {
  const text = printFormula(node);
  return needParens ? `(${text})` : text;
}

export function printFormula(node) {
  switch (node.type) {
    case 'number':
      return String(node.value);
    case 'string':
      return `"${node.value.replace(/"/g, '""')}"`;
    case 'boolean':
      return node.value ? 'TRUE' : 'FALSE';
    case 'ref':
      return node.text ?? node.ref;
    case 'range':
      return `${node.fromText ?? node.from}:${node.toText ?? node.to}`;
    case 'name':
      return node.name;
    case 'unary':
      return node.op + wrap(node.arg, precedence(node.arg) < UNARY_PRECEDENCE);
    case 'percent':
      return wrap(node.arg, precedence(node.arg) < PERCENT_PRECEDENCE) + '%';
    case 'binary': {
      const p = BINARY_PRECEDENCE[node.op];
      const rightAssoc = node.op === '^';
      const left = wrap(node.left, rightAssoc ? precedence(node.left) <= p : precedence(node.left) < p);
      const right = wrap(node.right, rightAssoc ? precedence(node.right) < p : precedence(node.right) <= p);
      return left + node.op + right;
    }
    case 'call':
      return `${node.name}(${node.args.map(printFormula).join(',')})`;
    default:
      throw new Error(`cannot print node type ${node.type}`);
  }
}
