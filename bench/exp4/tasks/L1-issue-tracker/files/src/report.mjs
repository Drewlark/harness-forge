/**
 * A Markdown status report: one section per status (in STATUSES order, empty sections left out),
 * each a bullet list of issues sorted by priority (urgent first) and then key, followed by totals.
 */
import { formatEstimate } from './format.mjs';
import { PRIORITIES, STATUSES } from './fields.mjs';
import { keyNumber } from './ids.mjs';
import { summarize } from './stats.mjs';

const HEADINGS = { open: 'Open', in_progress: 'In progress', blocked: 'Blocked', closed: 'Closed' };

function byUrgency(a, b) {
  return PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) || keyNumber(a.key) - keyNumber(b.key);
}

function bullet(issue) {
  const extras = [issue.priority];
  if (issue.assignee) extras.push(`@${issue.assignee}`);
  if (issue.estimate != null) extras.push(formatEstimate(issue.estimate));
  const labels = issue.labels.length ? ` ${issue.labels.map((l) => '`' + l + '`').join(' ')}` : '';
  return `- **${issue.key}** ${issue.title} (${extras.join(', ')})${labels}`;
}

export function markdownReport(issues, { title = 'Issue report' } = {}) {
  const out = [`# ${title}`, ''];
  for (const status of STATUSES) {
    const group = issues.filter((i) => i.status === status).sort(byUrgency);
    if (group.length === 0) continue;
    out.push(`## ${HEADINGS[status]} (${group.length})`, '');
    for (const issue of group) out.push(bullet(issue));
    out.push('');
  }
  const s = summarize(issues);
  out.push(`Total: ${s.total} issue${s.total === 1 ? '' : 's'}, ${s.unassigned} unassigned, estimated ${formatEstimate(s.estimate)}.`);
  return out.join('\n');
}
