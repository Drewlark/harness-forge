/**
 * The `track` command line, as a function so it can be tested without a terminal.
 *
 *   run(argv, { store, write }) -> exit code
 *
 * Commands:
 *   add <title> [-d text] [-p priority] [-l label]... [-a assignee] [-e estimate]
 *   show <key>
 *   list [-s sort] [--json]
 *   find <query...> [-s sort] [--me name] [--json]
 *   set <key> [-t title] [-d text] [-p priority] [-l label]... [--no-labels] [-a assignee] [-e estimate]
 *   start|block|close|reopen <key>
 *   delete <key>
 *   stats
 *   report [--title text]
 *   export [--csv]
 *   import [--csv] <text>
 *
 * Output goes to `write(text)`. Errors are written as `error: <message>` and give exit code 1;
 * bad usage gives exit code 2.
 */
import { parseArgs } from './args.mjs';
import { exportJSON } from './jsonio.mjs';
import { importCSV, toCSV } from './csv.mjs';
import { TrackerError, fail } from './errors.mjs';
import { formatDetail, formatIssue, formatTable } from './format.mjs';
import { markdownReport } from './report.mjs';
import { formatSummary, summarize } from './stats.mjs';

const EDIT_FLAGS = {
  title: { type: 'string', short: 't' },
  description: { type: 'string', short: 'd' },
  priority: { type: 'string', short: 'p' },
  label: { type: 'list', short: 'l' },
  'no-labels': { type: 'boolean' },
  assignee: { type: 'string', short: 'a' },
  estimate: { type: 'string', short: 'e' },
};

const LIST_FLAGS = { sort: { type: 'string', short: 's' }, me: { type: 'string' }, json: { type: 'boolean' } };

const STATUS_COMMANDS = { start: 'in_progress', block: 'blocked', close: 'closed', reopen: 'open' };

/** Turns edit flags into a patch for create/update. Estimates that are all digits become numbers. */
function patchFromFlags(flags) {
  const patch = {};
  for (const field of ['title', 'description', 'priority', 'assignee']) {
    if (flags[field] !== undefined) patch[field] = flags[field];
  }
  if (flags.estimate !== undefined) patch.estimate = /^\d+$/.test(flags.estimate) ? Number(flags.estimate) : flags.estimate;
  if (flags['no-labels']) patch.labels = [];
  else if (flags.label.length) patch.labels = flags.label;
  return patch;
}

function needKey(positional, command) {
  if (positional.length !== 1) fail('USAGE', `usage: ${command} <key>`);
  return positional[0];
}

function printIssues(issues, flags, write) {
  if (flags.json) write(JSON.stringify(issues, null, 2));
  else if (issues.length === 0) write('no issues');
  else write(formatTable(issues));
}

const COMMANDS = {
  add(args, { store, write }) {
    const { positional, flags } = parseArgs(args, EDIT_FLAGS);
    if (positional.length !== 1) fail('USAGE', 'usage: add <title> [options]');
    if (flags.title !== undefined) fail('USAGE', 'add takes the title as its argument, not --title');
    const issue = store.create({ ...patchFromFlags(flags), title: positional[0] });
    write(`created ${formatIssue(issue)}`);
  },
  show(args, { store, write }) {
    const { positional } = parseArgs(args, {});
    write(formatDetail(store.get(needKey(positional, 'show'))));
  },
  list(args, { store, write }) {
    const { positional, flags } = parseArgs(args, LIST_FLAGS);
    if (positional.length) fail('USAGE', 'usage: list [--sort field] [--json]');
    printIssues(store.list({ sort: flags.sort }), flags, write);
  },
  find(args, { store, write }) {
    const { positional, flags } = parseArgs(args, LIST_FLAGS);
    printIssues(store.find(positional.join(' '), { sort: flags.sort, me: flags.me }), flags, write);
  },
  set(args, { store, write }) {
    const { positional, flags } = parseArgs(args, EDIT_FLAGS);
    const key = needKey(positional, 'set <key> [options]');
    write(`updated ${formatIssue(store.update(key, patchFromFlags(flags)))}`);
  },
  delete(args, { store, write }) {
    const { positional } = parseArgs(args, {});
    const key = needKey(positional, 'delete');
    store.delete(key);
    write(`deleted ${key}`);
  },
  stats(args, { store, write }) {
    parseArgs(args, {});
    write(formatSummary(summarize(store.list())));
  },
  report(args, { store, write }) {
    const { flags } = parseArgs(args, { title: { type: 'string' } });
    write(markdownReport(store.list(), { title: flags.title }));
  },
  export(args, { store, write }) {
    const { flags } = parseArgs(args, { csv: { type: 'boolean' } });
    write(flags.csv ? toCSV(store.list()).trimEnd() : exportJSON(store));
  },
  import(args, { store, write }) {
    const { positional, flags } = parseArgs(args, { csv: { type: 'boolean' } });
    if (!flags.csv) fail('USAGE', 'only --csv import into an existing store is supported');
    if (positional.length !== 1) fail('USAGE', 'usage: import --csv <text>');
    write(`imported ${importCSV(store, positional[0])} issues`);
  },
};

for (const [command, status] of Object.entries(STATUS_COMMANDS)) {
  COMMANDS[command] = (args, { store, write }) => {
    const { positional } = parseArgs(args, {});
    const issue = store.update(needKey(positional, command), { status });
    write(`${issue.key} is now ${issue.status}`);
  };
}

export function run(argv, { store, write = (text) => process.stdout.write(text + '\n') }) {
  const [command, ...rest] = argv;
  const handler = Object.hasOwn(COMMANDS, command ?? '') ? COMMANDS[command] : null;
  if (!handler) {
    write(`error: unknown command: ${command ?? '(none)'}; try one of ${Object.keys(COMMANDS).join(', ')}`);
    return 2;
  }
  try {
    handler(rest, { store, write });
    return 0;
  } catch (err) {
    if (!(err instanceof TrackerError)) throw err;
    write(`error: ${err.message}`);
    return err.code === 'USAGE' || err.code === 'BAD_ARGS' ? 2 : 1;
  }
}
