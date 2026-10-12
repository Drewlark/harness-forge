/**
 * Command-line argument parsing for cli.mjs.
 *
 * `parseArgs(['add', 'Fix login', '--label', 'bug', '--label=ui', '-p', 'high', '--json'], SPEC)`
 * gives `{ positional: ['add', 'Fix login'], flags: { label: ['bug', 'ui'], priority: 'high', json: true } }`.
 *
 * SPEC maps long flag names to `{ type: 'string' | 'boolean' | 'list', short?: 'p' }`.
 * `--` ends flag parsing; everything after it is positional.
 */
import { fail } from './errors.mjs';

function findFlag(spec, name) {
  if (spec[name]) return name;
  for (const [long, def] of Object.entries(spec)) if (def.short === name) return long;
  return null;
}

export function parseArgs(argv, spec) {
  const positional = [];
  const flags = {};
  for (const [name, def] of Object.entries(spec)) {
    if (def.type === 'list') flags[name] = [];
    if (def.type === 'boolean') flags[name] = false;
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    const m = /^(?:--([a-z][a-z-]*)|-([a-z]))(?:=(.*))?$/.exec(arg);
    if (!m) {
      positional.push(arg);
      continue;
    }
    const given = m[1] ?? m[2];
    const name = findFlag(spec, given);
    if (!name) fail('BAD_ARGS', `unknown option: ${arg}`);
    const def = spec[name];
    if (def.type === 'boolean') {
      if (m[3] !== undefined) fail('BAD_ARGS', `option --${name} takes no value`);
      flags[name] = true;
      continue;
    }
    let value = m[3];
    if (value === undefined) {
      if (i + 1 >= argv.length) fail('BAD_ARGS', `option --${name} needs a value`);
      value = argv[++i];
    }
    if (def.type === 'list') flags[name].push(value);
    else flags[name] = value;
  }
  return { positional, flags };
}

/** Parses a number flag value; `undefined` stays `undefined`. */
export function intFlag(value, name) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) fail('BAD_ARGS', `--${name} must be a whole number`);
  return Number(value);
}
