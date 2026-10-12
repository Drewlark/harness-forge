/**
 * Parse a quick-add line such as "Buy milk !1 #home due:2026-10-20".
 *
 *   #word      a tag
 *   !N         the priority (1 is the highest; the default is 3)
 *   due:DATE   the due date
 *
 * Every other word is part of the title.
 */
export function parseLine(line) {
  const title = [];
  const tags = [];
  let priority = 3;
  let due = null;
  for (const word of line.trim().split(/\s+/)) {
    if (word.startsWith('#') && word.length > 1) {
      const tag = word.slice(1).toLowerCase();
      if (!tags.includes(tag)) tags.push(tag);
    } else if (/^!\d+$/.test(word)) {
      priority = Number(word.slice(1));
      if (![1, 2, 3].includes(priority)) throw new RangeError(`priority must be 1, 2 or 3: ${word}`);
    } else if (word.startsWith('due:')) {
      due = word.slice(4);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error(`invalid due date: ${due}`);
    } else if (word) title.push(word);
  }
  return { title: title.join(' '), tags, priority, due };
}
