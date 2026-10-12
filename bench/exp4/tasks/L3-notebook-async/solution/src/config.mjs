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

/** Loads <dir>/notebook.json. Resolves to null when the file does not exist. */
export async function loadConfig(dir) {
  let raw;
  try {
    raw = await readJson(path.join(dir, CONFIG_FILE));
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  return normalizeConfig(raw);
}

/** Saves the config to <dir>/notebook.json. Resolves to the saved config. */
export async function saveConfig(dir, config) {
  const normalized = normalizeConfig(config);
  await writeJson(path.join(dir, CONFIG_FILE), normalized);
  return normalized;
}
