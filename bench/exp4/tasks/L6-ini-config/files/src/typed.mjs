// Typed reads from a loaded config. Paths are 'section.key'. These work on any config object,
// so services call them on the result of loadConfig().
import { ConfigError } from './errors.mjs';

const MISSING = Symbol('missing');

function lookup(config, path) {
  const dot = path.indexOf('.');
  if (dot < 1) throw new TypeError(`path must be 'section.key': ${path}`);
  const section = config[path.slice(0, dot).toLowerCase()];
  const key = path.slice(dot + 1).toLowerCase();
  return section && Object.hasOwn(section, key) ? section[key] : MISSING;
}

function read(config, path, fallback) {
  const value = lookup(config, path);
  if (value !== MISSING) return value;
  if (fallback === undefined) throw new ConfigError('missing', { key: path });
  return fallback;
}

export function getString(config, path, fallback) {
  const v = read(config, path, fallback);
  if (Array.isArray(v)) throw new ConfigError('expected a single value, got a list', { key: path });
  return v;
}

export function getInt(config, path, fallback) {
  const v = read(config, path, fallback);
  if (typeof v === 'number') return v;
  if (typeof v !== 'string' || !/^-?\d+$/.test(v.trim())) throw new ConfigError(`expected an integer, got ${JSON.stringify(v)}`, { key: path });
  return Number(v.trim());
}

const TRUE = new Set(['true', 'yes', 'on', '1']);
const FALSE = new Set(['false', 'no', 'off', '0']);

export function getBool(config, path, fallback) {
  const v = read(config, path, fallback);
  if (typeof v === 'boolean') return v;
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (TRUE.has(s)) return true;
  if (FALSE.has(s)) return false;
  throw new ConfigError(`expected a boolean, got ${JSON.stringify(v)}`, { key: path });
}

/** A list value as is; a plain value is split at commas (items trimmed, empty ones dropped). */
export function getList(config, path, fallback) {
  const v = read(config, path, fallback);
  if (Array.isArray(v)) return [...v];
  return String(v).split(',').map((s) => s.trim()).filter(Boolean);
}

const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** '250ms', '30s', '5m', '1h30m', '2d' -> milliseconds. A bare number is milliseconds. */
export function getDuration(config, path, fallback) {
  const v = read(config, path, fallback);
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const parts = [...s.matchAll(/(\d+)(ms|s|m|h|d)/g)];
  if (!parts.length || parts.map((p) => p[0]).join('') !== s) throw new ConfigError(`expected a duration, got ${JSON.stringify(v)}`, { key: path });
  return parts.reduce((ms, p) => ms + Number(p[1]) * UNITS[p[2]], 0);
}
