// RFC 6901 JSON Pointer. See instruction for the spec.

function parsePointer(pointer) {
  if (typeof pointer !== 'string') throw new SyntaxError('pointer must be a string');
  if (pointer === '') return [];
  if (pointer[0] !== '/') throw new SyntaxError(`pointer must start with "/": ${pointer}`);
  return pointer
    .slice(1)
    .split('/')
    .map((tok) => {
      if (/~(?![01])/.test(tok)) throw new SyntaxError(`invalid escape in ${JSON.stringify(tok)}`);
      return tok.replace(/~1/g, '/').replace(/~0/g, '~');
    });
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function arrayIndex(arr, tok, max) {
  if (!/^(0|[1-9][0-9]*)$/.test(tok)) throw new RangeError(`invalid array index ${JSON.stringify(tok)}`);
  const i = Number(tok);
  if (i > max) throw new RangeError(`array index ${i} out of range`);
  return i;
}

function step(cur, tok) {
  if (Array.isArray(cur)) return cur[arrayIndex(cur, tok, cur.length - 1)];
  if (isObject(cur)) {
    if (!Object.hasOwn(cur, tok)) throw new ReferenceError(`missing key ${JSON.stringify(tok)}`);
    return cur[tok];
  }
  throw new ReferenceError(`cannot index into ${cur === null ? 'null' : typeof cur}`);
}

export function get(doc, pointer) {
  let cur = doc;
  for (const tok of parsePointer(pointer)) cur = step(cur, tok);
  return cur;
}

function setIn(cur, tokens, k, value) {
  const tok = tokens[k];
  if (k === tokens.length - 1) {
    if (Array.isArray(cur)) {
      const i = tok === '-' ? cur.length : arrayIndex(cur, tok, cur.length);
      const copy = cur.slice();
      copy[i] = value;
      return copy;
    }
    if (isObject(cur)) return { ...cur, [tok]: value };
    throw new ReferenceError(`cannot index into ${cur === null ? 'null' : typeof cur}`);
  }
  const child = step(cur, tok);
  const updated = setIn(child, tokens, k + 1, value);
  if (Array.isArray(cur)) {
    const copy = cur.slice();
    copy[Number(tok)] = updated;
    return copy;
  }
  return { ...cur, [tok]: updated };
}

export function set(doc, pointer, value) {
  const tokens = parsePointer(pointer);
  if (tokens.length === 0) return value;
  return setIn(doc, tokens, 0, value);
}
