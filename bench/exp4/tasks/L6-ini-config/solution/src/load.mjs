// Layered loading: sources, then environment overrides, then interpolation. See SPEC.md, section 3.
import { parseIni } from './ini.mjs';
import { interpolate } from './interpolate.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** Loads a frozen config from INI sources and environment variables. */
export function loadConfig({ sources, env = {}, prefix = 'APP' } = {}) {
  const merged = {};
  for (const { name, text } of sources) {
    const parsed = parseIni(text, name);
    for (const [section, keys] of Object.entries(parsed)) {
      const target = (merged[section] ??= {});
      for (const [key, value] of Object.entries(keys)) target[key] = Array.isArray(value) ? [...value] : value;
    }
  }

  const start = `${prefix}__`;
  for (const name of Object.keys(env).filter((n) => n.startsWith(start)).sort()) {
    const parts = name.slice(start.length).split('__');
    if (parts.length !== 2 || parts.some((p) => p === '')) continue;
    const [section, key] = parts.map((p) => p.toLowerCase());
    const target = (merged[section] ??= {});
    const value = String(env[name]);
    target[key] = Array.isArray(target[key]) ? value.split(',').map((s) => s.trim()).filter(Boolean) : value;
  }

  return deepFreeze(interpolate(merged, env));
}
