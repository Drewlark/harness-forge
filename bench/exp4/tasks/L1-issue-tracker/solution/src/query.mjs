/**
 * A small query language for finding issues.
 *
 * A query is a list of terms separated by whitespace; an issue matches when it matches every term.
 *   status:<status>[,<status>...]      the issue has one of those statuses
 *   priority:<priority>[,...]          the issue has one of those priorities
 *   priority:>=<priority>              also >, <, <=, by rank low < medium < high < urgent
 *   label:<label>[,...]                the issue has one of those labels
 *   assignee:<name>[,...]              assigned to one of them; `none` = unassigned, `me` = options.me
 *   created:[op]YYYY-MM-DD             UTC date of creation (also updated:)
 *   "a phrase"                         the title or description contains the phrase
 *   any other word                     the title or description contains the word
 * Any term may start with `-` to exclude what it matches. Values are case-insensitive.
 * An empty query matches everything.
 */
import { utcDate } from './clock.mjs';
import { fail } from './errors.mjs';
import { isPriority, isStatus, priorityRank } from './fields.mjs';

export const QUERY_FIELDS = ['status', 'priority', 'label', 'assignee', 'created', 'updated'];

/** Splits a query into tokens `{ text, quoted, negate }` (negate is only set for `-"..."`). */
export function tokenize(query) {
  if (typeof query !== 'string') fail('BAD_QUERY', 'a query must be a string');
  const tokens = [];
  let i = 0;
  while (i < query.length) {
    if (/\s/.test(query[i])) {
      i++;
      continue;
    }
    const negate = query[i] === '-' && query[i + 1] === '"';
    const start = negate ? i + 1 : i;
    if (query[start] === '"') {
      const end = query.indexOf('"', start + 1);
      if (end === -1) fail('BAD_QUERY', 'unclosed quote');
      tokens.push({ text: query.slice(start + 1, end), quoted: true, negate });
      i = end + 1;
      continue;
    }
    let j = i;
    while (j < query.length && !/\s/.test(query[j])) j++;
    tokens.push({ text: query.slice(i, j), quoted: false, negate: false });
    i = j;
  }
  return tokens;
}

function splitValues(field, raw) {
  const values = raw.split(',');
  if (values.some((v) => v === '')) fail('BAD_QUERY', `missing value for ${field}`);
  return values;
}

const OP_RE = /^(>=|<=|>|<)?(.*)$/;
const COMPARE = {
  '>': (c) => c > 0,
  '>=': (c) => c >= 0,
  '<': (c) => c < 0,
  '<=': (c) => c <= 0,
  '=': (c) => c === 0,
};

function validDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const d = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

function parseField(field, raw) {
  const value = raw.toLowerCase();
  if (value === '') fail('BAD_QUERY', `missing value for ${field}`);
  switch (field) {
    case 'status': {
      const values = splitValues(field, value);
      for (const v of values) if (!isStatus(v)) fail('BAD_QUERY', `unknown status: ${v}`);
      return { values };
    }
    case 'priority': {
      const [, op, rest] = OP_RE.exec(value);
      if (op) {
        if (!isPriority(rest)) fail('BAD_QUERY', `unknown priority: ${rest}`);
        return { op, value: rest };
      }
      const values = splitValues(field, value);
      for (const v of values) if (!isPriority(v)) fail('BAD_QUERY', `unknown priority: ${v}`);
      return { values };
    }
    case 'label':
    case 'assignee':
      return { values: splitValues(field, value) };
    case 'created':
    case 'updated': {
      const [, op, date] = OP_RE.exec(value);
      if (!validDate(date)) fail('BAD_QUERY', `bad date for ${field}: ${date}`);
      return { op: op ?? '=', value: date };
    }
    default:
      return fail('BAD_QUERY', `unknown field: ${field}`);
  }
}

function parseTerm(token) {
  if (token.quoted) return { type: 'text', value: token.text.toLowerCase(), negate: token.negate };
  let text = token.text;
  let negate = false;
  if (text.length > 1 && text.startsWith('-')) {
    negate = true;
    text = text.slice(1);
  }
  const m = /^([a-z]+):(.*)$/.exec(text);
  if (!m) return { type: 'text', value: text.toLowerCase(), negate };
  if (!QUERY_FIELDS.includes(m[1])) fail('BAD_QUERY', `unknown field: ${m[1]}`);
  return { type: 'field', field: m[1], ...parseField(m[1], m[2]), negate };
}

/** The terms of a query, e.g. `[{ type: 'field', field: 'status', values: ['open'], negate: false }, ...]`. */
export function parseQuery(query) {
  return tokenize(query).map(parseTerm);
}

function compileTerm(term, options) {
  if (term.type === 'text') return (issue) => issue.title.toLowerCase().includes(term.value) || (issue.description ?? '').toLowerCase().includes(term.value);
  switch (term.field) {
    case 'status':
      return (issue) => term.values.includes(issue.status);
    case 'priority':
      if (term.op) return (issue) => COMPARE[term.op](priorityRank(issue.priority) - priorityRank(term.value));
      return (issue) => term.values.includes(issue.priority);
    case 'label':
      return (issue) => term.values.some((v) => issue.labels.includes(v));
    case 'assignee': {
      const wanted = term.values.map((v) => {
        if (v === 'none') return null;
        if (v === 'me') {
          if (typeof options.me !== 'string' || options.me === '') fail('BAD_QUERY', 'assignee:me needs the me option');
          return options.me.toLowerCase();
        }
        return v;
      });
      return (issue) => wanted.includes(issue.assignee ?? null);
    }
    case 'created':
    case 'updated':
      return (issue) => {
        const day = utcDate(issue[term.field]);
        return COMPARE[term.op](day < term.value ? -1 : day > term.value ? 1 : 0);
      };
    default:
      return fail('BAD_QUERY', `unknown field: ${term.field}`);
  }
}

/** A predicate `(issue) => boolean` for a query. */
export function compileQuery(query, options = {}) {
  const predicates = parseQuery(query).map((term) => {
    const p = compileTerm(term, options);
    return term.negate ? (issue) => !p(issue) : p;
  });
  return (issue) => predicates.every((p) => p(issue));
}

export function matches(issue, query, options = {}) {
  return compileQuery(query, options)(issue);
}
