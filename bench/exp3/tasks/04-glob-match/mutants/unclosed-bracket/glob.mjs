const escapeRe = (c) => c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

function compileClass(pattern, i) {
  let start = i + 1;
  const negate = pattern[start] === '!';
  if (negate) start++;
  const close = pattern.indexOf(']', start);
  if (close === -1) return null;
  const body = pattern.slice(start, close).replace(/[\\\]^]/g, '\\$&');
  const source = negate ? `[^/${body}]` : `(?!/)[${body}]`;
  return { source, next: close + 1 };
}

function compile(pattern) {
  let re = '';
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === '\\' && i + 1 < pattern.length) {
      re += escapeRe(pattern[i + 1]);
      i += 2;
    } else if (c === '*') {
      const segmentStart = i === 0 || pattern[i - 1] === '/';
      const segmentEnd = i + 2 === pattern.length || pattern[i + 2] === '/';
      if (pattern[i + 1] === '*' && segmentStart && segmentEnd) {
        if (i + 2 === pattern.length) {
          re += i === 0 ? '.*' : '.+';
          i += 2;
        } else {
          re += '(?:[^/]+/)*';
          i += 3;
        }
      } else {
        while (pattern[i] === '*') i++;
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
      i++;
    } else if (c === '[') {
      const cls = compileClass(pattern, i);
      if (cls) {
        re += cls.source;
        i = cls.next;
      } else {
        throw new SyntaxError(`unclosed [ in ${JSON.stringify(pattern)}`);
      }
    } else {
      re += escapeRe(c);
      i++;
    }
  }
  return new RegExp(`^${re}$`);
}

export function globMatch(pattern, path) {
  return compile(pattern).test(path);
}
