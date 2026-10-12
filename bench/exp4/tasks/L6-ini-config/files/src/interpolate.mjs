// ${...} expansion. See SPEC.md, section 2.
import { ConfigError } from './errors.mjs';

/** Returns a new config with every reference expanded. */
export function interpolate(config, env = {}) {
  throw new ConfigError('interpolate is not implemented yet');
}
