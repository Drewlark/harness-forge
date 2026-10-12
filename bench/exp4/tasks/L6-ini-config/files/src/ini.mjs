// INI parsing. See SPEC.md, section 1.
import { ConfigError } from './errors.mjs';

/** Parses INI text into a config: { section: { key: string | string[] } }. */
export function parseIni(text, file = '<input>') {
  throw new ConfigError('parseIni is not implemented yet', { file });
}
