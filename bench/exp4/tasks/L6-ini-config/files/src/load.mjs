// Layered loading: sources, then environment overrides, then interpolation. See SPEC.md, section 3.
import { ConfigError } from './errors.mjs';
import { parseIni } from './ini.mjs';
import { interpolate } from './interpolate.mjs';

/** Loads a frozen config from INI sources and environment variables. */
export function loadConfig({ sources, env = {}, prefix = 'APP' } = {}) {
  throw new ConfigError('loadConfig is not implemented yet');
}
