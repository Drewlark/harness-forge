/**
 * The issue store: an in-memory collection of issues with keys `<PREFIX>-<n>`.
 *
 * Every method returns copies; the store's own objects never leave it.
 */
import { systemClock } from './clock.mjs';
import { fail } from './errors.mjs';
import { FIELDS, priorityRank, statusRank } from './fields.mjs';
import { checkPrefix, formatKey, parseKey } from './ids.mjs';
import { compileQuery } from './query.mjs';
import { normalizeInput, normalizePatch } from './validate.mjs';

function clone(issue) {
  return { ...issue, labels: [...issue.labels] };
}

function copyValue(value) {
  return Array.isArray(value) ? [...value] : value;
}

function sameValue(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i]);
  return a === b;
}

const TRANSITIONS = {
  open: ['in_progress', 'blocked', 'closed'],
  in_progress: ['open', 'blocked', 'closed'],
  blocked: ['open', 'in_progress'],
  closed: ['open'],
};

const SORTS = {
  key: (a, b) => parseKey(a.key).n - parseKey(b.key).n,
  title: (a, b) => {
    const x = a.title.toLowerCase();
    const y = b.title.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  },
  status: (a, b) => statusRank(a.status) - statusRank(b.status),
  priority: (a, b) => priorityRank(a.priority) - priorityRank(b.priority),
  created: (a, b) => Date.parse(a.created) - Date.parse(b.created),
  updated: (a, b) => Date.parse(a.updated) - Date.parse(b.updated),
};

function sortIssues(issues, sort) {
  if (sort === undefined) return issues;
  const m = typeof sort === 'string' ? /^(-?)([a-z]+)$/.exec(sort) : null;
  if (!m || !Object.hasOwn(SORTS, m[2])) fail('BAD_SORT', `unknown sort: ${String(sort)}`);
  const dir = m[1] ? -1 : 1;
  const cmp = SORTS[m[2]];
  return issues.sort((a, b) => dir * cmp(a, b) || SORTS.key(a, b));
}

export class IssueStore {
  #issues = new Map();
  #history = new Map();
  #next = 1;

  constructor({ prefix = 'ISS', clock = systemClock() } = {}) {
    this.prefix = checkPrefix(prefix);
    this.clock = clock;
  }

  get size() {
    return this.#issues.size;
  }

  /** The number the next created issue will get. */
  get nextNumber() {
    return this.#next;
  }

  create(input) {
    const fields = normalizeInput(input);
    const now = this.clock();
    const key = formatKey(this.prefix, this.#next);
    this.#next++;
    const issue = { key, ...fields, created: now, updated: now, closedAt: fields.status === 'closed' ? now : null };
    this.#issues.set(key, issue);
    this.#history.set(key, []);
    return clone(issue);
  }

  /** The canonical key for a key given in any case, with spaces around it. */
  #canonical(key) {
    if (typeof key !== 'string') fail('BAD_KEY', `malformed issue key: ${String(key)}`);
    const { prefix, n } = parseKey(key.trim().toUpperCase());
    if (prefix !== this.prefix) fail('NOT_FOUND', `no such issue: ${key}`);
    return formatKey(prefix, n);
  }

  #find(key) {
    const issue = this.#issues.get(this.#canonical(key));
    if (!issue) fail('NOT_FOUND', `no such issue: ${String(key)}`);
    return issue;
  }

  has(key) {
    return this.#issues.has(key);
  }

  get(key) {
    return clone(this.#find(key));
  }

  /** Works out the changes a patch would make to an issue, without making them. */
  #plan(issue, patch) {
    const changes = normalizePatch(patch);
    if (changes.status !== undefined && changes.status !== issue.status && !TRANSITIONS[issue.status].includes(changes.status)) {
      fail('BAD_TRANSITION', `cannot move ${issue.key} from ${issue.status} to ${changes.status}`);
    }
    return FIELDS.filter((f) => changes[f] !== undefined && !sameValue(changes[f], issue[f])).map((field) => ({ field, from: issue[field], to: changes[field] }));
  }

  #apply(issue, diffs) {
    if (diffs.length === 0) return false;
    const now = this.clock();
    for (const { field, to } of diffs) issue[field] = copyValue(to);
    issue.updated = now;
    const statusDiff = diffs.find((d) => d.field === 'status');
    if (statusDiff) issue.closedAt = statusDiff.to === 'closed' ? now : null;
    const log = this.#history.get(issue.key);
    for (const { field, from, to } of diffs) log.push({ at: now, field, from: copyValue(from), to: copyValue(to) });
    return true;
  }

  update(key, patch) {
    const issue = this.#find(key);
    this.#apply(issue, this.#plan(issue, patch));
    return clone(issue);
  }

  /** Applies a patch to every issue matching a query, all or nothing. Returns how many changed. */
  bulkUpdate(query, patch, options = {}) {
    const matches = compileQuery(query, options);
    const targets = [...this.#issues.values()].filter((issue) => matches(clone(issue)));
    const plans = targets.map((issue) => [issue, this.#plan(issue, patch)]);
    let changed = 0;
    for (const [issue, diffs] of plans) if (this.#apply(issue, diffs)) changed++;
    return changed;
  }

  /** The changes made to an issue by update, oldest first. */
  history(key) {
    const issue = this.#find(key);
    return this.#history.get(issue.key).map((e) => ({ ...e, from: copyValue(e.from), to: copyValue(e.to) }));
  }

  /** Removes an issue. Returns true; throws NOT_FOUND when there is none. */
  delete(key) {
    const issue = this.#find(key);
    this.#issues.delete(issue.key);
    this.#history.delete(issue.key);
    return true;
  }

  /** All issues, in key order unless `options.sort` says otherwise. */
  list(options = {}) {
    return sortIssues([...this.#issues.values()].map(clone), options.sort);
  }

  /** Issues matching a query (see query.mjs). `options.me` is passed to the query. */
  find(query, options = {}) {
    const matches = compileQuery(query, options);
    return this.list(options).filter(matches);
  }

  /** Everything needed to rebuild the store (used by export). */
  snapshot() {
    return { prefix: this.prefix, next: this.#next, issues: this.list() };
  }

  /**
   * Adds complete issues (with key, created and updated) as they are, e.g. from an import.
   * Keys must use this store's prefix and must not exist yet. The next key number moves past the
   * highest loaded key (and at least to `next`, when given).
   */
  load(records, { next } = {}) {
    const prepared = [];
    const seen = new Set();
    for (const record of records) {
      const { prefix } = parseKey(record.key);
      if (prefix !== this.prefix) fail('BAD_KEY', `key ${record.key} does not use prefix ${this.prefix}`);
      if (this.#issues.has(record.key) || seen.has(record.key)) fail('DUPLICATE_KEY', `duplicate key: ${record.key}`);
      seen.add(record.key);
      const input = {};
      for (const field of FIELDS) input[field] = record[field];
      const fields = normalizeInput(input);
      for (const stamp of ['created', 'updated']) {
        if (typeof record[stamp] !== 'string' || Number.isNaN(Date.parse(record[stamp]))) fail('BAD_TIMESTAMP', `bad ${stamp} for ${record.key}`);
      }
      let closedAt = null;
      if (fields.status === 'closed') closedAt = typeof record.closedAt === 'string' && !Number.isNaN(Date.parse(record.closedAt)) ? record.closedAt : record.updated;
      prepared.push({ key: record.key, ...fields, created: record.created, updated: record.updated, closedAt });
    }
    for (const issue of prepared) {
      this.#issues.set(issue.key, issue);
      this.#history.set(issue.key, []);
      this.#next = Math.max(this.#next, parseKey(issue.key).n + 1);
    }
    if (Number.isInteger(next)) this.#next = Math.max(this.#next, next);
    const sorted = [...this.#issues.values()].sort((a, b) => parseKey(a.key).n - parseKey(b.key).n);
    this.#issues = new Map(sorted.map((i) => [i.key, i]));
    return prepared.length;
  }
}
