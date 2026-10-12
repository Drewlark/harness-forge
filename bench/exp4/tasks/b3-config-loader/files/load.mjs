import { coerce } from './coerce.mjs';
import { parseIni } from './parse.mjs';

/**
 * Load a config from INI text: the defaults, overridden by the file's (coerced) values.
 * A section in the file is merged key by key into the same section of the defaults.
 */
export function loadConfig(text, { defaults = {} } = {}) {
  const config = structuredClone(defaults);
  for (const [key, value] of Object.entries(parseIni(text))) {
    if (typeof value === 'object') {
      config[key] = { ...config[key] };
      for (const [k, v] of Object.entries(value)) config[key][k] = coerce(v);
    } else {
      config[key] = coerce(value);
    }
  }
  return config;
}

/** Look up a dotted path such as "server.port", or `fallback` when it is not set. */
export function get(config, path, fallback) {
  let node = config;
  for (const part of path.split('.')) node = node?.[part];
  return node || fallback;
}
