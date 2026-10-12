/**
 * Validation and normalization of issue fields. Every validator takes a raw value and returns the
 * value to store, or throws a TrackerError.
 */
import { fail } from './errors.mjs';
import { DEFAULTS, FIELDS, isPriority, isStatus } from './fields.mjs';

export function validateTitle(title) {
  if (typeof title !== 'string' || title === '') fail('EMPTY_TITLE', 'an issue needs a title');
  return title;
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

export function validateLabels(labels) {
  if (labels == null) return [];
  if (!Array.isArray(labels)) fail('BAD_LABEL', 'labels must be an array of strings');
  for (const label of labels) {
    if (typeof label !== 'string' || label === '') fail('BAD_LABEL', `bad label: ${String(label)}`);
  }
  return [...labels];
}

const ASSIGNEE_RE = /^[a-z][a-z0-9_.-]*$/i;

export function validateAssignee(assignee) {
  if (assignee == null || assignee === '') return null;
  if (typeof assignee !== 'string' || !ASSIGNEE_RE.test(assignee)) fail('BAD_ASSIGNEE', `bad assignee: ${String(assignee)}`);
  return assignee.toLowerCase();
}

/** Estimates are whole minutes. */
export function validateEstimate(estimate) {
  if (estimate == null) return null;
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
