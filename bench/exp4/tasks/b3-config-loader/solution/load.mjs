import { coerce } from './coerce.mjs';
import { parseIni } from './parse.mjs';

/** A raw value from the file or the environment: quoted values are kept as strings. */
function convert(raw) {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1);
  return coerce(raw);
}

/**
 * Load a config from INI text: the defaults, overridden by the file's (converted) values, then
 * by APP_* environment variables. A section is merged key by key into the same section below it.
 */
export function loadConfig(text, { defaults = {}, env = {}, required = [] } = {}) {
  const config = structuredClone(defaults);
  const set = (section, key, raw) => {
    if (section === null) config[key] = convert(raw);
    else config[section] = { ...config[section], [key]: convert(raw) };
  };
  for (const [key, value] of Object.entries(parseIni(text))) {
    if (typeof value === 'object') {
      config[key] = { ...config[key] };
      for (const [k, v] of Object.entries(value)) set(key, k, v);
    } else {
      set(null, key, value);
    }
  }
  for (const [name, raw] of Object.entries(env)) {
    if (!name.startsWith('APP_') || raw === undefined) continue;
    const rest = name.slice(4).toLowerCase();
    const split = rest.indexOf('__');
    if (split === -1) set(null, rest, raw);
    else set(rest.slice(0, split), rest.slice(split + 2), raw);
  }
  for (const path of required) {
    if (get(config, path) === undefined) throw new Error(`missing required key: ${path}`);
  }
  return config;
}

/** Look up a dotted path such as "server.port", or `fallback` when it is not set. */
export function get(config, path, fallback) {
  let node = config;
  for (const part of path.split('.')) node = node?.[part];
  return node === undefined ? fallback : node;
}
