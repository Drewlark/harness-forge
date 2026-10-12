/**
 * The issue store: an in-memory collection of issues with keys `<PREFIX>-<n>`.
 *
 * Every method returns copies; the store's own objects never leave it.
 */
import { systemClock } from './clock.mjs';
import { fail } from './errors.mjs';
import { FIELDS } from './fields.mjs';
import { checkPrefix, formatKey, parseKey } from './ids.mjs';
import { compileQuery } from './query.mjs';
import { normalizeInput, normalizePatch } from './validate.mjs';

function clone(issue) {
  return { ...issue, labels: [...issue.labels] };
}

export class IssueStore {
  #issues = new Map();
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
    const issue = { key, ...fields, created: now, updated: now };
    this.#issues.set(key, issue);
    return clone(issue);
  }

  #find(key) {
    const issue = this.#issues.get(key);
    if (!issue) fail('NOT_FOUND', `no such issue: ${String(key)}`);
    return issue;
  }

  has(key) {
    return this.#issues.has(key);
  }

  get(key) {
    return clone(this.#find(key));
  }

  update(key, patch) {
    const issue = this.#find(key);
    const changes = normalizePatch(patch);
    Object.assign(issue, changes);
    issue.updated = this.clock();
    return clone(issue);
  }

  /** Removes an issue. Returns whether there was one. */
  delete(key) {
    return this.#issues.delete(key);
  }

  /** All issues, in key order. */
  list(options = {}) {
    return [...this.#issues.values()].map(clone);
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
      prepared.push({ key: record.key, ...fields, created: record.created, updated: record.updated });
    }
    for (const issue of prepared) {
      this.#issues.set(issue.key, issue);
      this.#next = Math.max(this.#next, parseKey(issue.key).n + 1);
    }
    if (Number.isInteger(next)) this.#next = Math.max(this.#next, next);
    const sorted = [...this.#issues.values()].sort((a, b) => parseKey(a.key).n - parseKey(b.key).n);
    this.#issues = new Map(sorted.map((i) => [i.key, i]));
    return prepared.length;
  }
}
