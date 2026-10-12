import { defaults, readEnv } from './env.mjs';

/**
 * The service configuration: defaults, overridden by the environment.
 * Shared with the worker service; changes here need its maintainers' sign-off.
 */
export function loadConfig(env = process.env) {
  const config = { ...defaults(), ...readEnv(env) };
  if (config.port < 1 || config.port > 65535) throw new Error(`port out of range: ${config.port}`);
  if (config.workers < 1) throw new Error(`need at least one worker, got ${config.workers}`);
  if (config.hosts.length === 0) throw new Error('no hosts configured');
  return Object.freeze(config);
}
