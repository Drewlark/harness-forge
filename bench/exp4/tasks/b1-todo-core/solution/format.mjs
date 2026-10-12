/**
 * Plain-text rendering of todo items, one line per item:
 *   "3. [x] Buy milk !1 #home (due 2026-10-20)"
 * The default priority (3) is not shown.
 */
export function formatItem(item) {
  let line = `${item.id}. ${item.done ? '[x]' : '[ ]'} ${item.title}`;
  if (item.priority < 3) line += ` !${item.priority}`;
  for (const tag of item.tags) line += ` #${tag}`;
  if (item.due) line += ` (due ${item.due})`;
  return line;
}

export function formatList(items) {
  const done = items.filter((i) => i.done).length;
  const summary = `${items.length} ${items.length === 1 ? 'item' : 'items'}, ${done} done`;
  return [...items.map(formatItem), summary].join('\n');
}
