import { loadConfig } from './config.mjs';

/** What the service will start, derived from its configuration. */
export function plan(config) {
  return {
    name: config.name,
    listen: config.hosts.map((host) => `${host}:${config.port}`),
    adminPort: config.port + 1,
    logLevel: config.debug ? 'debug' : 'info',
    workers: Array.from({ length: config.workers }, (_, i) => `${config.name}-worker-${i + 1}`),
  };
}

/** plan() for the current process environment. */
export function planFromEnv(env = process.env) {
  return plan(loadConfig(env));
}
