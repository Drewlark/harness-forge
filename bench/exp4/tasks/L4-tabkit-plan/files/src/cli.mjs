// Command line: node src/cli.mjs <file.csv> [--select a,b] [--where col=value]... [--sort col]
//                                [--limit n] [--types] [--format table|csv|describe]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseCsv, stringifyCsv } from './csv.mjs';
import { describe } from './describe.mjs';
import { formatTable } from './format.mjs';
import { select, sortBy, where } from './select.mjs';
import { coerce } from './types.mjs';
import { withRows } from './table.mjs';

const FORMATS = ['table', 'csv', 'describe'];

/**
 * Parses command-line arguments.
 * @param {string[]} argv The arguments after the script name.
 * @returns {{file: string, select: ?string[], where: Array<[string, string]>, sort: ?string, limit: ?number, types: boolean, format: string}} The options.
 */
export function parseArgs(argv) {
  const opts = { file: null, select: null, where: [], sort: null, limit: null, types: false, format: 'table' };
  const args = [...argv];
  const value = (flag) => {
    if (args.length === 0 || args[0].startsWith('--')) throw new Error(`missing value for ${flag}`);
    return args.shift();
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--select') opts.select = value(arg).split(',').map((s) => s.trim());
    else if (arg === '--where') {
      const v = value(arg);
      const eq = v.indexOf('=');
      if (eq < 1) throw new Error(`bad --where: ${v}`);
      opts.where.push([v.slice(0, eq), v.slice(eq + 1)]);
    } else if (arg === '--sort') opts.sort = value(arg);
    else if (arg === '--limit') {
      const v = value(arg);
      if (!/^\d+$/.test(v)) throw new Error(`bad --limit: ${v}`);
      opts.limit = Number(v);
    } else if (arg === '--types') opts.types = true;
    else if (arg === '--format') {
      opts.format = value(arg);
      if (!FORMATS.includes(opts.format)) throw new Error(`unknown format: ${opts.format}`);
    } else if (arg.startsWith('--')) throw new Error(`unknown option: ${arg}`);
    else if (opts.file === null) opts.file = arg;
    else throw new Error(`unexpected argument: ${arg}`);
  }
  if (opts.file === null) throw new Error('no input file');
  return opts;
}

/**
 * Runs the command line and returns what it prints. --where compares the text as written in the file
 * (before --types), then --types converts, then --sort, --limit and --select apply, in that order.
 * @param {string[]} argv The arguments after the script name.
 * @param {Function} [readFile] (path) => text; defaults to reading the file system.
 * @returns {string} The output.
 */
export function run(argv, readFile = (p) => readFileSync(p, 'utf8')) {
  const opts = parseArgs(argv);
  let table = parseCsv(readFile(opts.file));
  if (opts.where.length) table = where(table, Object.fromEntries(opts.where));
  if (opts.types) table = coerce(table);
  if (opts.sort) table = sortBy(table, opts.sort);
  if (opts.limit !== null) table = withRows(table, table.rows.slice(0, opts.limit));
  if (opts.select) table = select(table, opts.select);
  if (opts.format === 'csv') return stringifyCsv(table);
  if (opts.format === 'describe') return formatTable(describe(table));
  return formatTable(table);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.stdout.write(run(process.argv.slice(2)) + '\n');
  } catch (e) {
    process.stderr.write(`tabkit: ${e.message}\n`);
    process.exitCode = 1;
  }
}
