// Arithmetic expression evaluator. See instruction for the grammar.
// Parses the whole input into an AST first (so syntax errors win over
// evaluation errors), then evaluates it.

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    if ('+-*/%^()'.includes(c)) {
      tokens.push({ type: c });
      i++;
      continue;
    }
    if (c >= '0' && c <= '9') {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i));
      const text = m[0];
      i += text.length;
      if (src[i] === '.') throw new SyntaxError(`invalid number at ${i}`);
      tokens.push({ type: 'num', value: Number(text) });
      continue;
    }
    throw new SyntaxError(`unexpected character ${JSON.stringify(c)} at ${i}`);
  }
  return tokens;
}

function parse(tokens) {
  let pos = 0;
  const peek = () => tokens[pos] && tokens[pos].type;
  const expect = (type) => {
    if (peek() !== type) throw new SyntaxError(`expected ${type}`);
    pos++;
  };

  function expr() {
    let node = term();
    while (peek() === '+' || peek() === '-') {
      const op = tokens[pos++].type;
      node = { op, left: node, right: term() };
    }
    return node;
  }
  function term() {
    let node = unary();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = tokens[pos++].type;
      node = { op, left: node, right: unary() };
    }
    return node;
  }
  function unary() {
    if (peek() === '-') {
      pos++;
      return { op: 'neg', arg: unary() };
    }
    return power();
  }
  function power() {
    const base = primary();
    if (peek() === '^') {
      pos++;
      return { op: '^', left: base, right: unary() };
    }
    return base;
  }
  function primary() {
    const t = tokens[pos];
    if (!t) throw new SyntaxError('unexpected end of input');
    if (t.type === 'num') {
      pos++;
      return { op: 'num', value: t.value };
    }
    if (t.type === '(') {
      pos++;
      const node = expr();
      expect(')');
      return node;
    }
    throw new SyntaxError(`unexpected token ${t.type}`);
  }

  const tree = expr();
  if (pos !== tokens.length) throw new SyntaxError(`unexpected token ${tokens[pos].type}`);
  return tree;
}

function run(node) {
  switch (node.op) {
    case 'num':
      return node.value;
    case 'neg':
      return -run(node.arg);
    case '+':
      return run(node.left) + run(node.right);
    case '-':
      return run(node.left) - run(node.right);
    case '*':
      return run(node.left) * run(node.right);
    case '^':
      return run(node.left) ** run(node.right);
    case '/':
    case '%': {
      const a = run(node.left);
      const b = run(node.right);
      if (b === 0) throw new RangeError('division by zero');
      return node.op === '/' ? a / b : a % b;
    }
    default:
      throw new Error(`unknown node ${node.op}`);
  }
}

export function evaluate(expr) {
  if (typeof expr !== 'string') throw new SyntaxError('expression must be a string');
  return run(parse(tokenize(expr)));
}
