// node src/cli.mjs [--prefix P] [--get section.key] file.ini [more.ini ...]
// Loads the files (later ones override earlier ones) plus process.env, and prints the result as
// INI, or a single value with --get.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConfigError } from './errors.mjs';
import { loadConfig } from './load.mjs';
import { getString } from './typed.mjs';

function quote(value) {
  return /^[^\s"'#;\\$][^"#;\\$]*$/.test(value) && value === value.trim() ? value : JSON.stringify(value);
}

/** A config as INI text, sections in order, lists as key[] lines. */
export function formatIni(config) {
  const out = [];
  for (const [section, keys] of Object.entries(config)) {
    if (out.length) out.push('');
    out.push(`[${section}]`);
    for (const [key, value] of Object.entries(keys)) {
      if (Array.isArray(value)) for (const item of value) out.push(`${key}[] = ${quote(item)}`);
      else out.push(`${key} = ${quote(value)}`);
    }
  }
  return out.join('\n') + '\n';
}

export function parseArgs(argv) {
  const opts = { prefix: 'APP', get: null, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--prefix') opts.prefix = argv[++i];
    else if (a === '--get') opts.get = argv[++i];
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.files.push(a);
  }
  if (!opts.files.length) throw new Error('no config files given');
  return opts;
}

export function main(argv, env) {
  const opts = parseArgs(argv);
  const sources = opts.files.map((name) => ({ name, text: readFileSync(name, 'utf8') }));
  const config = loadConfig({ sources, env, prefix: opts.prefix });
  return opts.get ? getString(config, opts.get) + '\n' : formatIni(config);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(main(process.argv.slice(2), process.env));
  } catch (err) {
    console.error(err instanceof ConfigError ? `config error: ${err.message}` : `error: ${err.message}`);
    process.exit(1);
  }
}
