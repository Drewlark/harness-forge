// Reads the service's settings from environment variables.
// Each variable has a config key, a type and a default.

export const SCHEMA = {
  APP_NAME: { key: 'name', type: 'string', default: 'svc' },
  APP_PORT: { key: 'port', type: 'number', default: 3000 },
  APP_WORKERS: { key: 'workers', type: 'number', default: 2 },
  APP_DEBUG: { key: 'debug', type: 'boolean', default: false },
  APP_HOSTS: { key: 'hosts', type: 'list', default: ['localhost'] },
};

const TRUE = new Set(['true', '1', 'yes', 'on']);
const FALSE = new Set(['false', '0', 'no', 'off']);

function convert(name, spec, raw) {
  switch (spec.type) {
    case 'list':
      return raw.split(',').map((s) => s.trim()).filter(Boolean);
    case 'number': {
      const text = raw.trim();
      if (!/^\d+$/.test(text)) throw new Error(`${name} must be a whole number, got ${JSON.stringify(raw)}`);
      return Number(text);
    }
    case 'boolean': {
      const text = raw.trim().toLowerCase();
      if (TRUE.has(text)) return true;
      if (FALSE.has(text)) return false;
      throw new Error(`${name} must be true/false, yes/no, on/off or 1/0, got ${JSON.stringify(raw)}`);
    }
    default:
      return raw;
  }
}

/** The settings present in `env`, keyed by config key. Variables that are not set are left out. */
export function readEnv(env) {
  const out = {};
  for (const [name, spec] of Object.entries(SCHEMA)) {
    if (env[name] === undefined) continue;
    out[spec.key] = convert(name, spec, env[name]);
  }
  return out;
}

/** Defaults for every setting, keyed by config key. */
export function defaults() {
  const out = {};
  for (const spec of Object.values(SCHEMA)) {
    out[spec.key] = Array.isArray(spec.default) ? [...spec.default] : spec.default;
  }
  return out;
}
