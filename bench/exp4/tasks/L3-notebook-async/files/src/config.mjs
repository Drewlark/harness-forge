// The notebook's own settings, kept in notebook.json.
import path from 'node:path';
import { isMissing, readJson, writeJson } from './fsx.mjs';

export const CONFIG_FILE = 'notebook.json';

export const DEFAULTS = Object.freeze({
  version: 1,
  name: 'notebook',
  maxTitle: 120,
  defaultFormat: 'json',
});

/** Checks a loaded config and fills in defaults. Throws on an unsupported version. */
export function normalizeConfig(raw) {
  const config = { ...DEFAULTS, ...raw };
  if (config.version !== 1) throw new Error(`unsupported notebook version: ${config.version}`);
  if (!Number.isInteger(config.maxTitle) || config.maxTitle < 1) throw new Error('maxTitle must be a positive integer');
  return config;
}

/** Loads <dir>/notebook.json. Gives null when the file does not exist. */
export function loadConfig(dir, cb) {
  readJson(path.join(dir, CONFIG_FILE), (err, raw) => {
    if (isMissing(err)) return cb(null, null);
    if (err) return cb(err);
    let config;
    try {
      config = normalizeConfig(raw);
    } catch (e) {
      return cb(e);
    }
    cb(null, config);
  });
}

/** Saves the config to <dir>/notebook.json. Gives the saved config. */
export function saveConfig(dir, config, cb) {
  let normalized;
  try {
    normalized = normalizeConfig(config);
  } catch (e) {
    return process.nextTick(cb, e);
  }
  writeJson(path.join(dir, CONFIG_FILE), normalized, (err) => {
    if (err) return cb(err);
    cb(null, normalized);
  });
}
