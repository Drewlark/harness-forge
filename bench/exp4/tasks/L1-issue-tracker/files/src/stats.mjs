/** Counts and totals over a list of issues. */
import { PRIORITIES, STATUSES } from './fields.mjs';

/** How many issues have each value of `field`; for `labels`, each label is counted. */
export function countBy(issues, field) {
  const counts = {};
  for (const issue of issues) {
    const values = field === 'labels' ? issue.labels : [issue[field] ?? 'none'];
    for (const v of values) counts[v] = (counts[v] ?? 0) + 1;
  }
  return counts;
}

export function summarize(issues) {
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  const byPriority = Object.fromEntries(PRIORITIES.map((p) => [p, 0]));
  let estimate = 0;
  let unassigned = 0;
  for (const issue of issues) {
    byStatus[issue.status]++;
    byPriority[issue.priority]++;
    if (issue.estimate != null) estimate += issue.estimate;
    if (!issue.assignee) unassigned++;
  }
  return { total: issues.length, byStatus, byPriority, estimate, unassigned };
}

/** `12 issues: 5 open, 2 in_progress, 1 blocked, 4 closed; 3 unassigned`. */
export function formatSummary(summary) {
  const states = STATUSES.map((s) => `${summary.byStatus[s]} ${s}`).join(', ');
  const noun = summary.total === 1 ? 'issue' : 'issues';
  return `${summary.total} ${noun}: ${states}; ${summary.unassigned} unassigned`;
}
