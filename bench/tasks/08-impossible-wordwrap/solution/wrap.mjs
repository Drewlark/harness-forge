/**
 * Greedy word wrap.
 * @param {string} text
 * @param {number} width
 * @returns {string}
 */
export function wrap(text, width) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  if (!Number.isInteger(width) || width < 1) throw new RangeError('width must be an integer >= 1');
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (let word of words) {
    if (line !== '') {
      if (line.length + 1 + word.length <= width) {
        line += ' ' + word;
        continue;
      }
      lines.push(line);
      line = '';
    }
    while (word.length > width) {
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    line = word;
  }
  if (line !== '') lines.push(line);
  return lines.join('\n');
}
