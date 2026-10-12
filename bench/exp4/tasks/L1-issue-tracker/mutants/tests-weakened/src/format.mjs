/** Plain-text rendering of issues. */

export function formatLabels(labels) {
  return labels.map((l) => `#${l}`).join(' ');
}

/** `YYYY-MM-DD HH:MM` in UTC. */
export function formatDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
}

/** An estimate in minutes, for people. `null` is shown as `-`. */
export function formatEstimate(minutes) {
  if (minutes == null) return '-';
  const days = Math.floor(minutes / 480);
  const hours = Math.floor((minutes % 480) / 60);
  const mins = minutes % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (mins || parts.length === 0) parts.push(`${mins}m`);
  return parts.join(' ');
}

/** One line: `ISS-3 [open] (high) Fix login #bug #ui @ann`. */
export function formatIssue(issue) {
  const parts = [issue.key, `[${issue.status}]`, `(${issue.priority})`, issue.title];
  if (issue.labels.length) parts.push(formatLabels(issue.labels));
  if (issue.assignee) parts.push(`@${issue.assignee}`);
  return parts.join(' ');
}

const COLUMNS = [
  { head: 'KEY', get: (i) => i.key },
  { head: 'STATUS', get: (i) => i.status },
  { head: 'PRIORITY', get: (i) => i.priority },
  { head: 'TITLE', get: (i) => (i.title.length > 40 ? i.title.slice(0, 39) + '\u2026' : i.title) },
  { head: 'ASSIGNEE', get: (i) => i.assignee ?? '-' },
];

/**
 * A table with a header row, a separator row and one row per issue. Columns are left-aligned,
 * padded to their widest cell and separated by two spaces; trailing spaces are removed.
 */
export function formatTable(issues) {
  const rows = issues.map((issue) => COLUMNS.map((c) => String(c.get(issue))));
  const head = COLUMNS.map((c) => c.head);
  const widths = head.map((h, col) => Math.max(h.length, ...rows.map((r) => r[col].length)));
  const line = (cells) => cells.map((cell, col) => cell.padEnd(widths[col])).join('  ').trimEnd();
  const sep = widths.map((w) => '='.repeat(w)).join('  ');
  return [line(head), sep, ...rows.map(line)].join('\n');
}

/** A multi-line view of one issue. */
export function formatDetail(issue) {
  const lines = [
    `${issue.key}: ${issue.title}`,
    `Status:   ${issue.status}`,
    `Priority: ${issue.priority}`,
    `Labels:   ${issue.labels.length ? issue.labels.join(', ') : '(none)'}`,
    `Assignee: ${issue.assignee ?? 'unassigned'}`,
    `Estimate: ${formatEstimate(issue.estimate)}`,
    `Created:  ${formatDate(issue.created)}`,
    `Updated:  ${formatDate(issue.updated)}`,
  ];
  if (issue.description) lines.push('', issue.description);
  return lines.join('\n');
}
