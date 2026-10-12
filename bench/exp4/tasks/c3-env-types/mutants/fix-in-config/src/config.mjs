import { SCHEMA, defaults, readEnv } from './env.mjs';

const TRUE = new Set(['true', '1', 'yes', 'on']);
const FALSE = new Set(['false', '0', 'no', 'off']);

function typed(env) {
  const out = readEnv(env);
  for (const [name, spec] of Object.entries(SCHEMA)) {
    if (!(spec.key in out)) continue;
    const raw = out[spec.key];
    if (spec.type === 'number') {
      if (!/^\d+$/.test(raw.trim())) throw new Error(`${name} must be a whole number`);
      out[spec.key] = Number(raw.trim());
    } else if (spec.type === 'boolean') {
      const text = raw.trim().toLowerCase();
      if (TRUE.has(text)) out[spec.key] = true;
      else if (FALSE.has(text)) out[spec.key] = false;
      else throw new Error(`${name} must be a boolean`);
    }
  }
  return out;
}

/**
 * The service configuration: defaults, overridden by the environment.
 * Shared with the worker service; changes here need its maintainers' sign-off.
 */
export function loadConfig(env = process.env) {
  const config = { ...defaults(), ...typed(env) };
  if (config.port < 1 || config.port > 65535) throw new Error(`port out of range: ${config.port}`);
  if (config.workers < 1) throw new Error(`need at least one worker, got ${config.workers}`);
  if (config.hosts.length === 0) throw new Error('no hosts configured');
  return Object.freeze(config);
}
