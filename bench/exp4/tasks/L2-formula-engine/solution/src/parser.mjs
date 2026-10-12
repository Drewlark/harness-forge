/**
 * Parses formula text (without the leading `=`) into an AST:
 *   { type: 'number', value }            { type: 'string', value }       { type: 'boolean', value }
 *   { type: 'ref', ref: 'A1', text: '$A1' }                 `ref` is canonical, `text` as written
 *   { type: 'range', from: 'A1', to: 'B3', fromText, toText }
 *   { type: 'name', name: 'Prices' }     an identifier that is not a reference, boolean or function
 *   { type: 'unary', op: '-', arg }      { type: 'binary', op, left, right }
 *   { type: 'percent', arg }             a postfix %
 *   { type: 'call', name: 'SUM', args }  function names are uppercased
 *
 * Precedence, loosest first: comparisons (= <> < > <= >=), &, + -, * /, ^ (right-associative),
 * postfix %, unary + and -. References are uppercased.
 */
import { FormulaSyntaxError } from './errors.mjs';
import { formatAbsRef, parseAbsRef } from './refs-abs.mjs';
import { formatRef } from './refs.mjs';
import { tokenize } from './tokenizer.mjs';

export const BINARY_PRECEDENCE = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
export const UNARY_PRECEDENCE = 6;
export const PERCENT_PRECEDENCE = 7;

/** A ref node for reference text such as `$a1`, or null when the text is not a reference. */
export function refNode(text) {
  const r = parseAbsRef(text);
  if (!r) return null;
  return { type: 'ref', ref: formatRef(r), text: formatAbsRef(r) };
}

export function parse(text) {
  if (typeof text !== 'string') throw new FormulaSyntaxError('formula must be a string', 0);
  const tokens = tokenize(text);
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const isOp = (value) => peek().type === 'op' && peek().value === value;
  const expect = (value) => {
    if (!isOp(value)) throw new FormulaSyntaxError(`expected ${value}`, peek().pos);
    return next();
  };

  function expression(minPrec) {
    let left = unary();
    for (;;) {
      const tok = peek();
      const prec = tok.type === 'op' ? BINARY_PRECEDENCE[tok.value] : undefined;
      if (prec === undefined || prec < minPrec) return left;
      next();
      const right = expression(tok.value === '^' ? prec : prec + 1);
      left = { type: 'binary', op: tok.value, left, right };
    }
  }

  function unary() {
    if (isOp('-') || isOp('+')) {
      const op = next().value;
      return { type: 'unary', op, arg: unary() };
    }
    let node = primary();
    while (isOp('%')) {
      next();
      node = { type: 'percent', arg: node };
    }
    return node;
  }

  function primary() {
    const tok = next();
    if (tok.type === 'number') return { type: 'number', value: tok.value };
    if (tok.type === 'string') return { type: 'string', value: tok.value };
    if (tok.type === 'op' && tok.value === '(') {
      const inner = expression(1);
      expect(')');
      return inner;
    }
    if (tok.type === 'ident') {
      if (isOp('(') && !tok.value.includes('$')) {
        next();
        const args = [];
        if (!isOp(')')) {
          for (;;) {
            args.push(expression(1));
            if (isOp(',')) {
              next();
              continue;
            }
            break;
          }
        }
        expect(')');
        return { type: 'call', name: tok.value.toUpperCase(), args };
      }
      const upper = tok.value.toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') return { type: 'boolean', value: upper === 'TRUE' };
      const ref = refNode(tok.value);
      if (ref) {
        if (isOp(':')) {
          next();
          const end = next();
          const to = end.type === 'ident' ? refNode(end.value) : null;
          if (!to) throw new FormulaSyntaxError('expected a cell reference after :', end.pos);
          return { type: 'range', from: ref.ref, to: to.ref, fromText: ref.text, toText: to.text };
        }
        return ref;
      }
      if (tok.value.includes('$')) throw new FormulaSyntaxError(`bad reference ${tok.value}`, tok.pos);
      return { type: 'name', name: tok.value };
    }
    if (tok.type === 'end') throw new FormulaSyntaxError('unexpected end of formula', tok.pos);
    throw new FormulaSyntaxError(`unexpected ${JSON.stringify(tok.value)}`, tok.pos);
  }

  const ast = expression(1);
  if (peek().type !== 'end') throw new FormulaSyntaxError(`unexpected ${JSON.stringify(peek().value)}`, peek().pos);
  return ast;
}
