/**
 * A small query language for finding issues.
 *
 * A query is a list of terms separated by whitespace; an issue matches when it matches every term.
 *   status:<status>      the issue has that status
 *   priority:<priority>  the issue has that priority
 *   label:<label>        the issue has that label
 *   assignee:<name>      the issue is assigned to that person
 *   any other word       the issue's title contains the word (case-insensitive)
 * Field values are case-insensitive. An empty query matches everything.
 */
import { fail } from './errors.mjs';
import { isPriority, isStatus } from './fields.mjs';

export const QUERY_FIELDS = ['status', 'priority', 'label', 'assignee'];

export function tokenize(query) {
  if (typeof query !== 'string') fail('BAD_QUERY', 'a query must be a string');
  return query.trim().split(/\s+/).filter(Boolean);
}

function parseTerm(token) {
  const m = /^([a-z]+):(.*)$/.exec(token);
  if (!m || !QUERY_FIELDS.includes(m[1])) return { type: 'text', value: token.toLowerCase() };
  const [, field, raw] = m;
  const value = raw.toLowerCase();
  if (value === '') fail('BAD_QUERY', `missing value for ${field}`);
  if (field === 'status' && !isStatus(value)) fail('BAD_QUERY', `unknown status: ${value}`);
  if (field === 'priority' && !isPriority(value)) fail('BAD_QUERY', `unknown priority: ${value}`);
  return { type: 'field', field, value };
}

/** The terms of a query, e.g. `[{ type: 'field', field: 'status', value: 'open' }, { type: 'text', value: 'crash' }]`. */
export function parseQuery(query) {
  return tokenize(query).map(parseTerm);
}

function compileTerm(term) {
  if (term.type === 'text') return (issue) => issue.title.toLowerCase().includes(term.value);
  switch (term.field) {
    case 'status':
      return (issue) => issue.status === term.value;
    case 'priority':
      return (issue) => issue.priority === term.value;
    case 'label':
      return (issue) => issue.labels.includes(term.value);
    case 'assignee':
      return (issue) => issue.assignee === term.value;
    default:
      return fail('BAD_QUERY', `unknown field: ${term.field}`);
  }
}

/** A predicate `(issue) => boolean` for a query. */
export function compileQuery(query, options = {}) {
  const predicates = parseQuery(query).map((term) => compileTerm(term, options));
  return (issue) => predicates.every((p) => p(issue));
}

export function matches(issue, query, options = {}) {
  return compileQuery(query, options)(issue);
}
