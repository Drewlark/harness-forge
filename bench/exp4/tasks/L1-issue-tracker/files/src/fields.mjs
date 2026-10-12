/** The fields of an issue and their allowed values. */

export const STATUSES = ['open', 'in_progress', 'blocked', 'closed'];
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'];

/** Editable fields, in their canonical order. */
export const FIELDS = ['title', 'description', 'status', 'priority', 'labels', 'assignee', 'estimate'];

/** Values used by `create` for fields the input leaves out. `title` has no default. */
export const DEFAULTS = {
  description: '',
  status: 'open',
  priority: 'medium',
  labels: [],
  assignee: null,
  estimate: null,
};

export function priorityRank(priority) {
  return PRIORITIES.indexOf(priority);
}

export function statusRank(status) {
  return STATUSES.indexOf(status);
}

export function isStatus(value) {
  return STATUSES.includes(value);
}

export function isPriority(value) {
  return PRIORITIES.includes(value);
}
