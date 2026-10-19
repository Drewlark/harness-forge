/**
 * Small shared helpers for integrations: glob matching (path-scoped rules),
 * path jails (skills, memory, instruction imports), hashing and head truncation.
 *
 * Path jails follow the Anthropic memory-tool guidance (research/06 §5.2):
 * canonicalize, reject `..` / percent-encoded traversal, and check the real
 * path of the deepest existing ancestor so symlinks cannot escape the root.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** True if `child` is `root` or inside it (lexical check on resolved paths). */
export function isWithin(root: string, child: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function realpathOfDeepestExisting(p: string): string {
  let current = p;
  const suffix: string[] = [];
  while (true) {
    try {
      return path.join(fs.realpathSync(current), ...suffix.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return p;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Resolve `rel` inside `root` or throw. Rejects absolute paths outside root,
 * `..` segments that escape, percent-encoded traversal and symlink escapes.
 */
export function jailPath(root: string, rel: string): string {
  const decoded = safeDecode(rel);
  if (/\0/.test(decoded)) throw new Error(`invalid path "${rel}"`);
  const absRoot = path.resolve(root);
  const abs = path.resolve(absRoot, decoded);
  if (!isWithin(absRoot, abs)) throw new Error(`path "${rel}" resolves outside ${absRoot}`);
  const realRoot = realpathOfDeepestExisting(absRoot);
  const real = realpathOfDeepestExisting(abs);
  if (!isWithin(realRoot, real)) throw new Error(`path "${rel}" escapes ${absRoot} via a symlink`);
  return abs;
}

function safeDecode(s: string): string {
  let out = s;
  for (let i = 0; i < 3 && /%[0-9a-fA-F]{2}/.test(out); i++) {
    try {
      out = decodeURIComponent(out);
    } catch {
      break;
    }
  }
  return out;
}

const globCache = new Map<string, RegExp>();

/**
 * Convert a glob to a RegExp over forward-slash relative paths.
 * Supports `**`, `*`, `?`, `[...]`, `{a,b}`. Patterns without a `/` match at
 * any depth (like gitignore), e.g. `*.md` matches `docs/a.md`.
 */
export function globToRegExp(glob: string): RegExp {
  const cached = globCache.get(glob);
  if (cached) return cached;
  let g = glob.trim().replace(/\\/g, '/');
  if (g.startsWith('./')) g = g.slice(2);
  if (g.startsWith('/')) g = g.slice(1);
  else if (!g.includes('/')) g = `**/${g}`;
  if (g.endsWith('/')) g += '**';
  let re = '';
  let braces = 0;
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    switch (c) {
      case '*':
        if (g[i + 1] === '*') {
          const atStart = i === 0 || g[i - 1] === '/';
          const atEnd = i + 2 === g.length || g[i + 2] === '/';
          if (atStart && atEnd) {
            if (i + 2 === g.length) re += '.*';
            else {
              re += '(?:.*/)?';
              i++; // skip the slash after **
            }
            i++;
            break;
          }
          re += '[^/]*';
          i++;
          break;
        }
        re += '[^/]*';
        break;
      case '?':
        re += '[^/]';
        break;
      case '[': {
        // Compile the class as a whole: an unterminated `[` or a descending range such as
        // `[b-/]` would otherwise produce a RegExp that throws.
        const end = classEnd(g, i);
        if (end < 0) {
          re += '\\[';
          break;
        }
        let body = g.slice(i + 1, end);
        let head = '';
        if (body[0] === '!' || body[0] === '^') {
          head = '^';
          body = body.slice(1);
        }
        if (body[0] === ']') {
          head += '\\]'; // a leading `]` is a member, not the terminator
          body = body.slice(1);
        }
        re += `[${head}${classBody(body)}]`;
        i = end;
        break;
      }
      case '{':
        if (closingBrace(g, i) < 0) {
          re += '\\{'; // unterminated: a literal brace, not an unclosed group
          break;
        }
        braces++;
        re += '(?:';
        break;
      case '}':
        if (braces) {
          braces--;
          re += ')';
        } else re += '\\}';
        break;
      case ',':
        re += braces ? '|' : ',';
        break;
      default:
        re += /[.+^$()|\\]/.test(c) ? `\\${c}` : c;
    }
  }
  const out = new RegExp(`^${re}$`);
  globCache.set(glob, out);
  return out;
}

/** Index of the `]` closing the class that starts at `open`, or -1 when unclosed. */
function classEnd(g: string, open: number): number {
  let i = open + 1;
  if (g[i] === '!' || g[i] === '^') i++;
  if (g[i] === ']') i++;
  for (; i < g.length; i++) if (g[i] === ']') return i;
  return -1;
}

/** Class body to RegExp source: a `-` between two ascending characters is a range, any other `-` is literal. */
function classBody(body: string): string {
  const esc = (c: string) => (/[\\\]^-]/.test(c) ? `\\${c}` : c);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const a = body[i];
    const b = body[i + 1] === '-' && i + 2 < body.length ? body[i + 2] : undefined;
    if (b !== undefined && b >= a) {
      out += `${esc(a)}-${esc(b)}`;
      i += 2;
    } else out += esc(a);
  }
  return out;
}

/** Index of the `}` matching the `{` at `open` (nesting aware, skipping classes), or -1. */
function closingBrace(g: string, open: number): number {
  let depth = 0;
  for (let i = open; i < g.length; i++) {
    if (g[i] === '[' && classEnd(g, i) >= 0) i = classEnd(g, i);
    else if (g[i] === '{') depth++;
    else if (g[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

export function matchGlob(glob: string, relPath: string): boolean {
  return globToRegExp(glob).test(relPath.replace(/\\/g, '/').replace(/^\.\//, ''));
}

/** Keep the head of a text (instructions near the top matter most — research/06 §4.3). */
export function truncateHead(text: string, maxChars: number, note: string): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: `${text.slice(0, maxChars)}\n\n[${note}: ${text.length - maxChars} more characters not shown]`, truncated: true };
}

/** Truncate to a UTF-8 byte budget without splitting characters. */
export function truncateBytes(text: string, maxBytes: number): { text: string; truncated: boolean; bytes: number } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return { text, truncated: false, bytes: buf.length };
  let end = Math.max(0, maxBytes);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true, bytes: end };
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
