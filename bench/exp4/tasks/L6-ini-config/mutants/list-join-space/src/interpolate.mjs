// ${...} expansion. See SPEC.md, section 2.
import { ConfigError } from './errors.mjs';

const KEY_REF = /^(?:([A-Za-z0-9_-]+)\.)?([A-Za-z_][A-Za-z0-9_-]*)$/;
const ENV_REF = /^env:([A-Za-z0-9_]+)(?::-(.*))?$/s;

/** Returns a new config with every reference expanded. */
export function interpolate(config, env = {}) {
  const done = new Map(); // 'section.key' -> expanded value
  const stack = [];

  function resolve(section, key) {
    const id = `${section}.${key}`;
    if (done.has(id)) return done.get(id);
    stack.push(id);
    const raw = config[section][key];
    const value = Array.isArray(raw) ? raw.map((s) => expand(s, id, section)) : expand(raw, id, section);
    stack.pop();
    done.set(id, value);
    return value;
  }

  function expand(text, id, section) {
    const fail = (reason) => {
      throw new ConfigError(reason, { key: id });
    };
    let out = '';
    for (let i = 0; i < text.length; ) {
      if (text[i] === '$' && text[i + 1] === '$') {
        out += '$';
        i += 2;
      } else if (text[i] === '$' && text[i + 1] === '{') {
        const end = text.indexOf('}', i + 2);
        if (end < 0) fail('unterminated reference');
        const inner = text.slice(i + 2, end);
        out += lookup(inner, section, fail);
        i = end + 1;
      } else {
        out += text[i++];
      }
    }
    return out;
  }

  function lookup(inner, section, fail) {
    const e = ENV_REF.exec(inner);
    if (e) {
      const [, name, fallback] = e;
      const v = Object.hasOwn(env, name) ? env[name] : undefined;
      if (fallback !== undefined && (v === undefined || v === '')) return fallback;
      if (v === undefined) fail(`undefined environment variable ${name}`);
      return String(v);
    }
    const m = KEY_REF.exec(inner);
    if (!m) fail(`invalid reference \${${inner}}`);
    const target = { section: (m[1] ?? section).toLowerCase(), key: m[2].toLowerCase() };
    const id = `${target.section}.${target.key}`;
    if (!Object.hasOwn(config, target.section) || !Object.hasOwn(config[target.section], target.key)) fail(`unknown reference ${id}`);
    const at = stack.indexOf(id);
    if (at >= 0) fail(`circular reference ${[...stack.slice(at), id].join(' -> ')}`);
    const value = resolve(target.section, target.key);
    return Array.isArray(value) ? value.join(', ') : value;
  }

  const out = {};
  for (const section of Object.keys(config)) {
    out[section] = {};
    for (const key of Object.keys(config[section])) out[section][key] = resolve(section, key);
  }
  return out;
}
