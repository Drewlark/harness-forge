/**
 * Shell tokenizer and parser for `shell.ts` — quote/escape-aware tokens (single, double,
 * ANSI-C `$'…'`, backslashes), `$()`/backticks/`<()`/`>()` substitution bodies, `$((…))`
 * arithmetic, `${…}` expansions, heredoc bodies, fd-prefixed redirects, and a flat parser
 * that splits on control operators while skipping reserved words, `for`/`case` headers,
 * function definitions and subshell parens (recorded as `subshell`).
 *
 * Substitutions are collected wherever the shell runs them, not only at word level: inside
 * `${…}` (incl. `<()` when unquoted), `$((…))`/`((…))`/`$[…]` arithmetic, array assignments,
 * case patterns and `[[ … ]]`. `$((` counts as arithmetic only when closed by `))` (bash's
 * rule), so `$((cmd) )` is a command substitution. Inside these bodies quotes are not
 * honored, which errs toward extracting more commands.
 *
 * Deliberately a best-effort recognizer, not a full POSIX grammar: anything it cannot
 * balance (unterminated quotes/substitutions, stray parens, unterminated case) is reported
 * in `errors`, which callers treat as "unparseable → never auto-allow" (research/07 §4.4).
 */
import type { ShellWord } from './shell.ts';

const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'esac']);

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

export type Tok =
  | { k: 'word'; w: ShellWord }
  | { k: 'op'; v: string }
  | { k: 'redir'; v: string; fd?: number; heredoc?: { body: string; quoted: boolean } };

const META = ' \t\r\n;&|<>()';
const REDIR_OPS = ['&>>', '<<<', '<<-', '&>', '>>', '>|', '>&', '<&', '<<', '<>', '>', '<'];
const CTRL_OPS = [';;&', '&&', '||', ';;', ';&', '|&', ';', '|', '&', '(', ')'];

export function findBacktickEnd(src: string, i: number): number {
  for (; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === '`') return i;
  }
  return -1;
}

function skipDouble(src: string, i: number): number {
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') i += 2;
    else if (c === '"') return i;
    else if (c === '$' && src[i + 1] === '(') {
      const e = scanParens(src, i + 2);
      if (e < 0) return -1;
      i = e + 1;
    } else if (c === '`') {
      const e = findBacktickEnd(src, i + 1);
      if (e < 0) return -1;
      i = e + 1;
    } else i++;
  }
  return -1;
}

/** Index of the `)` closing a group whose `(` precedes `i`, honoring quotes and nesting; -1 if unterminated. */
export function scanParens(src: string, i: number, limit = src.length): number {
  let depth = 1;
  while (i < limit) {
    const c = src[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === "'") {
      const e = src.indexOf("'", i + 1);
      if (e < 0) return -1;
      i = e + 1;
      continue;
    }
    if (c === '"') {
      const e = skipDouble(src, i + 1);
      if (e < 0) return -1;
      i = e + 1;
      continue;
    }
    if (c === '`') {
      const e = findBacktickEnd(src, i + 1);
      if (e < 0) return -1;
      i = e + 1;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
    i++;
  }
  return -1;
}

function scanBraces(src: string, i: number): number {
  let depth = 1;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') i++;
    else if (c === "'") {
      const e = src.indexOf("'", i + 1);
      if (e < 0) return -1;
      i = e;
    } else if (c === '"') {
      const e = skipDouble(src, i + 1);
      if (e < 0) return -1;
      i = e;
    } else if (c === '$' && src[i + 1] === '(') {
      const e = scanParens(src, i + 2);
      if (e < 0) return -1;
      i = e;
    } else if (c === '`') {
      const e = findBacktickEnd(src, i + 1);
      if (e < 0) return -1;
      i = e;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

/**
 * For `((` / `$((` whose body starts at `i`: index of the `)` closing the body when it is
 * immediately followed by a second `)` (arithmetic), else -1 — bash's rule, so `$((a) )`
 * and `((a); (b))` are a command substitution / subshells, not arithmetic.
 */
function arithmeticEnd(src: string, i: number, limit = src.length): number {
  const e = scanParens(src, i, limit);
  return e >= 0 && e + 1 < limit && src[e + 1] === ')' ? e : -1;
}

const MAX_ARITH_NESTING = 8;
const unescapeBackticks = (body: string) => body.replace(/\\([`$\\])/g, '$1');

/**
 * Command substitutions nested in the body of a `${…}` expansion, `$((…))`/`((…))`/`$[…]`
 * arithmetic, an array assignment or an unquoted heredoc — places where the shell runs
 * `$()`/backticks (and, when `procSubs`, `<()`/`>()`) although the text is not a command.
 * Quotes are deliberately not honored (inside `"${x:-'…'}"` they are literal), so this errs
 * toward finding more commands; anything unterminated is reported in `errors`.
 */
export function nestedSubstitutions(text: string, errors: string[], procSubs = false): ShellWord['subs'] {
  const subs: ShellWord['subs'] = [];
  const scan = (from: number, to: number, proc: boolean, depth: number): boolean => {
    for (let i = from; i < to; i++) {
      const c = text[i];
      if (c === '\\') i++;
      else if (c === '$' && text[i + 1] === '(') {
        const a = text[i + 2] === '(' ? arithmeticEnd(text, i + 3, to) : -1;
        if (a >= 0) {
          // Bounded so adversarial `$(($((…` input stays linear (and off the stack limit).
          if (depth >= MAX_ARITH_NESTING) {
            errors.push(`arithmetic nested deeper than ${MAX_ARITH_NESTING} levels`);
            return false;
          }
          if (!scan(i + 3, a, false, depth + 1)) return false;
          i = a + 1;
          continue;
        }
        const e = scanParens(text, i + 2, to);
        if (e < 0) {
          errors.push('unterminated $( substitution');
          return false;
        }
        subs.push({ kind: '$()', body: text.slice(i + 2, e) });
        i = e;
      } else if (c === '`') {
        const e = findBacktickEnd(text, i + 1);
        if (e < 0 || e >= to) {
          errors.push('unterminated backtick');
          return false;
        }
        subs.push({ kind: '``', body: unescapeBackticks(text.slice(i + 1, e)) });
        i = e;
      } else if (proc && (c === '<' || c === '>') && text[i + 1] === '(') {
        const e = scanParens(text, i + 2, to);
        if (e < 0) {
          errors.push('unterminated process substitution');
          return false;
        }
        subs.push({ kind: c === '<' ? '<()' : '>()', body: text.slice(i + 2, e) });
        i = e;
      }
    }
    return true;
  };
  scan(0, text.length, procSubs, 0);
  return subs;
}

const ANSI_C: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v', '0': '\0' };

function readWord(src: string, start: number, errors: string[], inTest: boolean): { w: ShellWord; end: number } {
  const w: ShellWord = { value: '', raw: '', quoted: false, expansion: false, glob: false, subs: [] };
  const stops = inTest ? ' \t\r\n;' : META;
  let i = start;
  const n = src.length;
  const dollar = (j: number, inDouble: boolean): number => {
    // returns new index after handling `$…` at j, appending to value
    if (src[j + 1] === '(' && src[j + 2] === '(') {
      const e = arithmeticEnd(src, j + 3);
      if (e >= 0) {
        w.expansion = true;
        w.subs.push(...nestedSubstitutions(src.slice(j + 3, e), errors));
        w.value += src.slice(j, e + 2);
        return e + 2;
      }
      // not `))`-terminated: a `$( (…) … )` command substitution, handled below
    }
    if (src[j + 1] === '(') {
      const e = scanParens(src, j + 2);
      if (e < 0) {
        errors.push('unterminated $( substitution');
        w.value += src.slice(j);
        return n;
      }
      w.subs.push({ kind: '$()', body: src.slice(j + 2, e) });
      w.value += src.slice(j, e + 1);
      return e + 1;
    }
    if (src[j + 1] === '{') {
      const e = scanBraces(src, j + 2);
      if (e < 0) {
        errors.push('unterminated ${ expansion');
        w.value += src.slice(j);
        return n;
      }
      w.expansion = true;
      w.subs.push(...nestedSubstitutions(src.slice(j + 2, e), errors, !inDouble));
      w.value += src.slice(j, e + 1);
      return e + 1;
    }
    const m = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(src.slice(j + 1, j + 64));
    if (m && !(inDouble && m[0] === '"')) {
      w.expansion = true;
      w.value += '$' + m[0];
      return j + 1 + m[0].length;
    }
    w.value += '$';
    return j + 1;
  };

  while (i < n) {
    const c = src[i];
    // Process substitution; inside `[[ … ]]` (where `<`/`>` do not split words) it may sit mid-word.
    if ((c === '<' || c === '>') && src[i + 1] === '(' && (inTest || i === start)) {
      const e = scanParens(src, i + 2);
      if (e < 0) {
        errors.push('unterminated process substitution');
        w.value += src.slice(i);
        i = n;
        break;
      }
      w.subs.push({ kind: c === '<' ? '<()' : '>()', body: src.slice(i + 2, e) });
      w.value += src.slice(i, e + 1);
      i = e + 1;
      continue;
    }
    if (stops.includes(c)) {
      if (!inTest && c === '(' && /^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(w.value)) {
        const e = scanParens(src, i + 1);
        if (e < 0) {
          errors.push('unterminated array assignment');
          i = n;
          break;
        }
        w.subs.push(...nestedSubstitutions(src.slice(i + 1, e), errors, true));
        w.value += src.slice(i, e + 1);
        i = e + 1;
        continue;
      }
      break;
    }
    if (c === '\\') {
      if (src[i + 1] === '\n') i += 2;
      else if (i + 1 < n) {
        w.value += src[i + 1];
        w.quoted = true;
        i += 2;
      } else i++;
      continue;
    }
    if (c === "'") {
      const e = src.indexOf("'", i + 1);
      w.quoted = true;
      if (e < 0) {
        errors.push('unterminated single quote');
        w.value += src.slice(i + 1);
        i = n;
        break;
      }
      w.value += src.slice(i + 1, e);
      i = e + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === "'") {
      w.quoted = true;
      let j = i + 2;
      for (; j < n && src[j] !== "'"; j++) {
        if (src[j] === '\\' && j + 1 < n) {
          const esc = src[++j];
          if (esc === 'x') {
            const hex = /^[0-9a-fA-F]{1,2}/.exec(src.slice(j + 1, j + 3))?.[0] ?? '';
            w.value += hex ? String.fromCharCode(parseInt(hex, 16)) : 'x';
            j += hex.length;
          } else w.value += ANSI_C[esc] ?? esc;
        } else w.value += src[j];
      }
      if (j >= n) {
        errors.push("unterminated $' quote");
        i = n;
        break;
      }
      i = j + 1;
      continue;
    }
    if (c === '"') {
      w.quoted = true;
      let j = i + 1;
      while (j < n && src[j] !== '"') {
        const d = src[j];
        if (d === '\\' && j + 1 < n) {
          const e = src[j + 1];
          if ('$`"\\\n'.includes(e)) {
            if (e !== '\n') w.value += e;
            j += 2;
          } else {
            w.value += d;
            j++;
          }
          continue;
        }
        if (d === '$') {
          j = dollar(j, true);
          continue;
        }
        if (d === '`') {
          const e = findBacktickEnd(src, j + 1);
          if (e < 0) {
            errors.push('unterminated backtick');
            j = n;
            break;
          }
          w.subs.push({ kind: '``', body: unescapeBackticks(src.slice(j + 1, e)) });
          w.value += src.slice(j, e + 1);
          j = e + 1;
          continue;
        }
        w.value += d;
        j++;
      }
      if (j >= n) {
        if (!errors.includes('unterminated double quote')) errors.push('unterminated double quote');
        i = n;
        break;
      }
      i = j + 1;
      continue;
    }
    if (c === '`') {
      const e = findBacktickEnd(src, i + 1);
      if (e < 0) {
        errors.push('unterminated backtick');
        w.value += src.slice(i);
        i = n;
        break;
      }
      w.subs.push({ kind: '``', body: unescapeBackticks(src.slice(i + 1, e)) });
      w.value += src.slice(i, e + 1);
      i = e + 1;
      continue;
    }
    if (c === '$') {
      i = dollar(i, false);
      continue;
    }
    if (c === '*' || c === '?' || c === '[') w.glob = true;
    w.value += c;
    i++;
  }
  w.raw = src.slice(start, i);
  return { w, end: i };
}

export function tokenize(src: string, errors: string[]): Tok[] {
  const toks: Tok[] = [];
  const pendingHeredocs: number[] = [];
  let inTest = false;
  let i = 0;
  const n = src.length;
  const atCommandStart = () => {
    const last = toks[toks.length - 1];
    return !last || (last.k === 'op' && last.v !== ')') || (last.k === 'word' && !last.w.quoted && last.w.value === 'for');
  };
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    if (c === '\\' && src[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (c === '\n') {
      toks.push({ k: 'op', v: '\n' });
      i = readHeredocBodies(src, i + 1, toks, pendingHeredocs.splice(0));
      continue;
    }
    if (c === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (inTest && c === ';') {
      toks.push({ k: 'op', v: ';' });
      i++;
      continue;
    }
    if (!inTest) {
      if (c === '(' && src[i + 1] === '(' && atCommandStart()) {
        // Arithmetic commands are short; bound the scan so pathological `((((…` input stays linear.
        const e = arithmeticEnd(src, i + 2, Math.min(src.length, i + 1024));
        if (e > 0) {
          const subs = nestedSubstitutions(src.slice(i + 2, e), errors);
          toks.push({ k: 'word', w: { value: src.slice(i, e + 2), raw: src.slice(i, e + 2), quoted: false, expansion: true, glob: false, subs } });
          i = e + 2;
          continue;
        }
      }
      const fd = /^(\d+)(?=[<>])/.exec(src.slice(i, i + 12));
      if (fd && !(src[i + fd[0].length + 1] === '(')) {
        const op = REDIR_OPS.find((o) => src.startsWith(o, i + fd[0].length) && !o.startsWith('&'));
        if (op) {
          toks.push({ k: 'redir', v: op, fd: Number(fd[1]) });
          if (op === '<<' || op === '<<-') pendingHeredocs.push(toks.length - 1);
          i += fd[0].length + op.length;
          continue;
        }
      }
      if (!((c === '<' || c === '>') && src[i + 1] === '(')) {
        const redir = REDIR_OPS.find((o) => src.startsWith(o, i));
        if (redir) {
          toks.push({ k: 'redir', v: redir });
          if (redir === '<<' || redir === '<<-') pendingHeredocs.push(toks.length - 1);
          i += redir.length;
          continue;
        }
        const ctrl = CTRL_OPS.find((o) => src.startsWith(o, i));
        if (ctrl) {
          toks.push({ k: 'op', v: ctrl });
          i += ctrl.length;
          continue;
        }
      }
    }
    const commandStart = atCommandStart();
    const { w, end } = readWord(src, i, errors, inTest);
    toks.push({ k: 'word', w });
    if (!w.quoted && w.value === '[[' && commandStart) inTest = true;
    else if (inTest && !w.quoted && w.value === ']]') inTest = false;
    i = end === i ? i + 1 : end;
  }
  if (pendingHeredocs.length) readHeredocBodies(src, n, toks, pendingHeredocs);
  return toks;
}

function readHeredocBodies(src: string, i: number, toks: Tok[], pending: number[]): number {
  const n = src.length;
  for (const idx of pending) {
    const redir = toks[idx] as Extract<Tok, { k: 'redir' }>;
    const delimTok = toks[idx + 1];
    if (!delimTok || delimTok.k !== 'word') continue;
    const delim = delimTok.w.value;
    const strip = redir.v === '<<-';
    let body = '';
    while (i < n) {
      let e = src.indexOf('\n', i);
      if (e < 0) e = n;
      const line = src.slice(i, e);
      i = Math.min(n, e + 1);
      if ((strip ? line.replace(/^\t+/, '') : line) === delim) break;
      body += line + '\n';
    }
    redir.heredoc = { body, quoted: delimTok.w.quoted };
  }
  return i;
}

// ---------------------------------------------------------------------------
// Parser: tokens → raw simple commands
// ---------------------------------------------------------------------------

export interface RawRedirect {
  op: string;
  fd?: number;
  target?: ShellWord;
  heredoc?: { body: string; quoted: boolean };
}

export interface RawCommand {
  words: ShellWord[];
  redirects: RawRedirect[];
  pipeline: number;
  pipeIndex: number;
  subshell: boolean;
  header?: boolean;
}

export function parse(toks: Tok[], errors: string[]): RawCommand[] {
  const out: RawCommand[] = [];
  let cur: RawCommand | null = null;
  let pipeline = 0;
  let pipeIndex = 0;
  let parenDepth = 0;
  let caseDepth = 0;
  let casePattern = false;
  const fresh = (): RawCommand => ({ words: [], redirects: [], pipeline, pipeIndex, subshell: parenDepth > 0 });
  const flush = () => {
    if (cur && (cur.words.length || cur.redirects.length)) out.push(cur);
    cur = null;
  };
  for (let t = 0; t < toks.length; t++) {
    const tok = toks[t];
    if (tok.k === 'op') {
      if (tok.v === '|' || tok.v === '|&') {
        flush();
        pipeIndex++;
      } else if (tok.v === '(') {
        const c = cur as RawCommand | null;
        const next = toks[t + 1];
        if (c && c.words.length === 1 && next?.k === 'op' && next.v === ')') {
          // function definition `name() { … }`
          cur = null;
          t++;
          continue;
        }
        flush();
        parenDepth++;
      } else if (tok.v === ')') {
        if (caseDepth > 0 && casePattern) {
          cur = null;
          casePattern = false;
          continue;
        }
        flush();
        if (--parenDepth < 0) {
          errors.push('unbalanced )');
          parenDepth = 0;
        }
      } else {
        flush();
        if (caseDepth > 0 && (tok.v === ';;' || tok.v === ';&' || tok.v === ';;&')) casePattern = true;
        pipeline++;
        pipeIndex = 0;
      }
      continue;
    }
    if (tok.k === 'redir') {
      cur ??= fresh();
      const next = toks[t + 1];
      if (next?.k === 'word') {
        cur.redirects.push({ op: tok.v, fd: tok.fd, target: next.w, heredoc: tok.heredoc });
        t++;
      } else errors.push(`redirect ${tok.v} without a target`);
      continue;
    }
    const w = tok.w;
    const c = cur as RawCommand | null;
    if (!c || (c.words.length === 0 && !c.header)) {
      if (caseDepth > 0 && casePattern && !(w.value === 'esac' && !w.quoted)) {
        // Patterns are expanded, so their substitutions run: keep them as a header-only command.
        if (w.subs.length) out.push({ ...fresh(), header: true, words: [w] });
        continue;
      }
      if (!w.quoted) {
        if (w.value === 'case') {
          caseDepth++;
          while (t + 1 < toks.length && !(toks[t + 1].k === 'word' && (toks[t + 1] as { w: ShellWord }).w.value === 'in')) {
            const x = toks[++t];
            if (x.k === 'word') (cur ??= { ...fresh(), header: true }).words.push(x.w);
          }
          t++;
          flush();
          casePattern = true;
          continue;
        }
        if (w.value === 'esac') {
          caseDepth = Math.max(0, caseDepth - 1);
          casePattern = false;
          continue;
        }
        if (w.value === 'for' || w.value === 'select') {
          cur = { ...fresh(), header: true };
          continue;
        }
        if (w.value === 'function') {
          if (toks[t + 1]?.k === 'word') t++;
          continue;
        }
        if (RESERVED.has(w.value)) continue;
      }
    }
    if (c?.header && !w.quoted && w.value === 'do') {
      flush();
      continue;
    }
    cur ??= fresh();
    cur.words.push(w);
  }
  flush();
  if (parenDepth !== 0) errors.push('unbalanced parentheses');
  if (caseDepth !== 0) errors.push('unterminated case statement');
  return out;
}


/** `$()` and backtick bodies inside an unquoted heredoc (which the shell expands). */
export function extractSubstitutionBodies(text: string): string[] {
  return nestedSubstitutions(text, []).map((s) => s.body);
}
