const NUMBER = /^-?\d+(?:\.\d+)?$/;

function coerce(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
  return raw;
}

function readQuoted(rest) {
  let out = '';
  for (let i = 1; i < rest.length; i++) {
    const c = rest[i];
    if (c === '\\' && (rest[i + 1] === '"' || rest[i + 1] === '\\')) {
      out += rest[++i];
    } else if (c === '"') {
      return out;
    } else {
      out += c;
    }
  }
  return null;
}

function readValue(raw) {
  if (raw.startsWith('"')) return readQuoted(raw);
  const comment = raw.search(/\s[;#]/);
  const value = comment === -1 ? raw : raw.slice(0, comment);
  return coerce(value.trim());
}

export function parseIni(text) {
  const result = {};
  let target = result;
  const lines = text.split(/\r?\n/);
  lines.forEach((original, index) => {
    const line = original.trim();
    const fail = () => {
      throw new SyntaxError(`line ${index + 1}: cannot parse ${JSON.stringify(original)}`);
    };
    if (line === '' || line[0] === ';' || line[0] === '#') return;
    if (line[0] === '[') {
      if (!line.endsWith(']')) fail();
      const name = line.slice(1, -1).trim();
      if (!name) fail();
      target = result;
      for (const part of name.split('.')) {
        if (!part) fail();
        if (typeof target[part] !== 'object' || target[part] === null) target[part] = {};
        target = target[part];
      }
      return;
    }
    const eq = line.indexOf('=');
    if (eq === -1) fail();
    const key = line.slice(0, eq).trim();
    if (!key) fail();
    const value = readValue(line.slice(eq + 1).trim());
    if (value === null) fail();
    target[key] = value;
  });
  return result;
}
