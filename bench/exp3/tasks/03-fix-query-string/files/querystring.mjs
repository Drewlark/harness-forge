/**
 * Minimal query-string helpers.
 *
 *   parse('?a=1&b=2&b=3')      -> { a: '1', b: ['2', '3'] }
 *   stringify({ a: 1, b: [2] }) -> 'a=1&b=2'
 */

function decode(text) {
  try {
    return decodeURIComponent(text).replace(/\+/g, ' ');
  } catch {
    return text.replace(/\+/g, ' ');
  }
}

function encode(text) {
  return encodeURIComponent(text).replace(/%20/g, '+');
}

function addValue(result, key, value) {
  if (!Object.prototype.hasOwnProperty.call(result, key)) {
    result[key] = value;
  } else if (Array.isArray(result[key])) {
    result[key].push(value);
  } else {
    result[key] = [result[key], value];
  }
}

export function parse(text) {
  const result = {};
  const query = text.startsWith('?') ? text.slice(1) : text;
  for (const segment of query.split('&')) {
    if (segment === '') continue;
    const [rawKey, rawValue = ''] = segment.split('=');
    let key = decode(rawKey);
    const value = decode(rawValue);
    if (key.endsWith('[]')) key = key.slice(0, -2);
    addValue(result, key, value);
  }
  return result;
}

export function stringify(obj) {
  const pairs = [];
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    if (!value) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const v of values) {
      pairs.push(`${key}=${encode(String(v))}`);
    }
  }
  return pairs.join('&');
}
