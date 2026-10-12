function decode(text) {
  const spaced = text.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

function encode(text) {
  return encodeURIComponent(text).replace(/%20/g, '+');
}

function addValue(result, key, value, forceArray) {
  const has = Object.prototype.hasOwnProperty.call(result, key);
  if (!has) {
    result[key] = forceArray ? [value] : value;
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
    const eq = segment.indexOf('=');
    const rawKey = eq === -1 ? segment : segment.slice(0, eq);
    const rawValue = eq === -1 ? '' : segment.slice(eq + 1);
    let key = decode(rawKey);
    const value = decode(rawValue);
    const isList = key.endsWith('[]');
    if (isList) key = key.slice(0, -2);
    addValue(result, key, value, isList);
  }
  return result;
}

export function stringify(obj) {
  const pairs = [];
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    if (value === null || value === undefined) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const v of values) {
      pairs.push(`${encode(key)}=${encode(String(v))}`);
    }
  }
  return pairs.join('&');
}
