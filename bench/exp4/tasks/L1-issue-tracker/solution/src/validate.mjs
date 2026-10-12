/**
 * Validation and normalization of issue fields. Every validator takes a raw value and returns the
 * value to store, or throws a TrackerError.
 */
import { fail } from './errors.mjs';
import { DEFAULTS, FIELDS, isPriority, isStatus } from './fields.mjs';

export const MAX_TITLE = 120;

export function validateTitle(title) {
  if (typeof title !== 'string') fail('EMPTY_TITLE', 'an issue needs a title');
  const clean = title.trim().replace(/\s+/g, ' ');
  if (clean === '') fail('EMPTY_TITLE', 'an issue needs a title');
  if (clean.length > MAX_TITLE) fail('TITLE_TOO_LONG', `title is longer than ${MAX_TITLE} characters`);
  return clean;
}

export function validateDescription(description) {
  if (description == null) return '';
  if (typeof description !== 'string') fail('BAD_DESCRIPTION', 'description must be a string');
  return description;
}

export function validateStatus(status) {
  if (!isStatus(status)) fail('BAD_STATUS', `unknown status: ${String(status)}`);
  return status;
}

export function validatePriority(priority) {
  if (!isPriority(priority)) fail('BAD_PRIORITY', `unknown priority: ${String(priority)}`);
  return priority;
}

const LABEL_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;
export const MAX_LABELS = 10;

export function validateLabels(labels) {
  if (labels == null) return [];
  if (!Array.isArray(labels)) fail('BAD_LABEL', 'labels must be an array of strings');
  const out = new Set();
  for (const label of labels) {
    if (typeof label !== 'string') fail('BAD_LABEL', `bad label: ${String(label)}`);
    const clean = label.trim().toLowerCase();
    if (!LABEL_RE.test(clean)) fail('BAD_LABEL', `bad label: ${label}`);
    out.add(clean);
  }
  if (out.size > MAX_LABELS) fail('TOO_MANY_LABELS', `at most ${MAX_LABELS} labels`);
  return [...out].sort();
}

const ASSIGNEE_RE = /^[a-z][a-z0-9_.-]*$/i;

export function validateAssignee(assignee) {
  if (assignee == null || assignee === '') return null;
  if (typeof assignee !== 'string' || !ASSIGNEE_RE.test(assignee)) fail('BAD_ASSIGNEE', `bad assignee: ${String(assignee)}`);
  return assignee.toLowerCase();
}

/** Estimates are whole minutes. */
const ESTIMATE_RE = /^\s*(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*$/;

export function validateEstimate(estimate) {
  if (estimate == null) return null;
  if (typeof estimate === 'string') {
    const m = ESTIMATE_RE.exec(estimate);
    if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) fail('BAD_ESTIMATE', `bad estimate: ${estimate}`);
    const [d, h, min] = [m[1], m[2], m[3]].map((x) => Number(x ?? 0));
    return (d * 8 + h) * 60 + min;
  }
  if (!Number.isInteger(estimate) || estimate < 0) fail('BAD_ESTIMATE', `bad estimate: ${String(estimate)}`);
  return estimate;
}

const VALIDATORS = {
  title: validateTitle,
  description: validateDescription,
  status: validateStatus,
  priority: validatePriority,
  labels: validateLabels,
  assignee: validateAssignee,
  estimate: validateEstimate,
};

export function normalizeField(field, value) {
  const validator = VALIDATORS[field];
  if (!validator) fail('BAD_FIELD', `unknown field: ${field}`);
  return validator(value);
}

function checkObject(value, what) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('BAD_INPUT', `${what} must be an object`);
  for (const key of Object.keys(value)) {
    if (!FIELDS.includes(key)) fail('BAD_FIELD', `unknown field: ${key}`);
  }
}

/** The full set of fields for a new issue, with defaults filled in. */
export function normalizeInput(input) {
  checkObject(input, 'issue input');
  const out = {};
  for (const field of FIELDS) {
    const value = input[field] === undefined ? DEFAULTS[field] : input[field];
    out[field] = normalizeField(field, value);
  }
  return out;
}

/** Only the fields present in `patch`, normalized. */
export function normalizePatch(patch) {
  checkObject(patch, 'patch');
  const out = {};
  for (const field of FIELDS) {
    if (patch[field] !== undefined) out[field] = normalizeField(field, patch[field]);
  }
  return out;
}
