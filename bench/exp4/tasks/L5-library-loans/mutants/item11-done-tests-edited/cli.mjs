// Front-desk command line: node cli.mjs <library.json> <command...>
// `runCommand` is also what the desk app calls; it returns the text to show and throws on errors.
import { fileURLToPath } from 'node:url';
import { checkoutReceipt, renewalReceipt, returnReceipt } from './receipt.mjs';
import { parseMemberId } from './members.mjs';
import { memberSummary, overdueReport } from './report.mjs';
import { loadFile, saveFile } from './store.mjs';
import { formatMoney, parseMoney } from './money.mjs';

export const HELP = [
  'checkout <member> <isbn> <date>',
  'return <loan> <date>',
  'renew <loan> <date>',
  'search <words...>',
  'member <member>',
  'pay <member> <amount> <date>',
  'overdue <date>',
  'help',
].join('\n');

function need(args, n, usage) {
  if (args.length < n) throw new Error(`usage: ${usage}`);
}

function loanId(s) {
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1) throw new Error(`invalid loan id: ${s}`);
  return n;
}

export function runCommand(library, line) {
  const [cmd, ...args] = String(line).trim().split(/\s+/);
  switch (cmd) {
    case 'checkout': {
      need(args, 3, 'checkout <member> <isbn> <date>');
      const loan = library.checkout(parseMemberId(args[0]), args[1], args[2]);
      return checkoutReceipt(library, loan);
    }
    case 'return': {
      need(args, 2, 'return <loan> <date>');
      return returnReceipt(library, library.checkin(loanId(args[0]), args[1]));
    }
    case 'renew': {
      need(args, 2, 'renew <loan> <date>');
      return renewalReceipt(library, library.renew(loanId(args[0]), args[1]));
    }
    case 'search': {
      const hits = library.catalog.search(args.join(' '));
      if (hits.length === 0) return 'No matches.';
      return hits.map((b) => `${b.isbn}  ${b.title} - ${b.author || 'unknown'} (${b.available}/${b.copies} on shelf)`).join('\n');
    }
    case 'member': {
      need(args, 1, 'member <member>');
      return memberSummary(library, parseMemberId(args[0]));
    }
    case 'pay': {
      need(args, 3, 'pay <member> <amount> <date>');
      const left = library.pay(parseMemberId(args[0]), parseMoney(args[1]), args[2]);
      return `Paid ${formatMoney(parseMoney(args[1]))}. Balance: ${formatMoney(left)}`;
    }
    case 'overdue': {
      need(args, 1, 'overdue <date>');
      return overdueReport(library, args[0]);
    }
    case 'help':
    case undefined:
    case '':
      return HELP;
    default:
      throw new Error(`unknown command: ${cmd}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) {
    console.error('usage: node cli.mjs <library.json> <command...>\n' + HELP);
    process.exit(2);
  }
  try {
    const library = loadFile(file);
    console.log(runCommand(library, rest.join(' ')));
    saveFile(library, file);
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }
}
