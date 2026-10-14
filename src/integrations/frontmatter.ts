/**
 * Minimal YAML-frontmatter parser/serializer shared by skills (SKILL.md),
 * path-scoped rules (`.harness/rules/*.md`) and memory topic files.
 *
 * Why not a YAML library: the toolkit has zero runtime dependencies
 * (docs/CONVENTIONS.md) and frontmatter in these formats is deliberately simple
 * — the Agent Skills spec uses `name`, `description`, `license`, `compatibility`,
 * a string `metadata` map and `allowed-tools` (research/03 §4.6); Claude Code
 * rules use a `paths:` list; auto-memory uses `name/description/type/modified`
 * (research/06 §5.2).
 *
 * Supported subset:
 *  - `key: scalar` (plain, 'single' or "double" quoted; true/false/null/numbers)
 *  - multi-line plain scalars (indented continuation lines are folded with spaces)
 *  - block scalars `|`, `|-`, `|+`, `>`, `>-`, `>+`
 *  - flow sequences `[a, "b", c]` and flow maps `{a: 1}` of scalars
 *  - block sequences (`- item`) and nested block maps (indentation based)
 *  - `#` comments
 * Anything else is kept as a plain string and reported in `errors` — callers
 * treat frontmatter as best-effort metadata, never as executable config.
 */

export interface FrontmatterResult {
  data: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
  errors: string[];
}

const FENCE = /^---[ \t]*$/;
const END_FENCE = /^(---|\.\.\.)[ \t]*$/;

export function parseFrontmatter(text: string): FrontmatterResult {
  const src = text.replace(/^﻿/, '');
  const lines = src.split(/\r?\n/);
  if (!lines.length || !FENCE.test(lines[0])) return { data: {}, body: src, hasFrontmatter: false, errors: [] };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (END_FENCE.test(lines[i])) {
      end = i;
      break;
    }
  }
  if (end < 0) return { data: {}, body: src, hasFrontmatter: false, errors: ['frontmatter opening "---" has no closing fence'] };
  const errors: string[] = [];
  const data = parseYamlSubset(lines.slice(1, end), errors);
  const body = lines.slice(end + 1).join('\n').replace(/^\n+/, '');
  return { data: data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}, body, hasFrontmatter: true, errors };
}

interface Line {
  indent: number;
  text: string; // without indentation, comments stripped for structural lines
  raw: string;
  no: number;
}

function stripComment(s: string): string {
  // Remove " #..." comments outside quotes.
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q && s[i - 1] !== '\\') q = null;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:[{,-]/.test(s[i - 1])) q = c;
    } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i).trimEnd();
    }
  }
  return s;
}

/** Parse the lines between the fences. Exported for tests and tooling. */
export function parseYamlSubset(rawLines: string[], errors: string[] = []): unknown {
  const lines: Line[] = rawLines.map((raw, no) => {
    const indent = raw.length - raw.replace(/^[ \t]+/, '').length;
    return { indent, text: raw.slice(indent), raw, no: no + 2 };
  });
  const pos = { i: 0 };
  skipBlank(lines, pos);
  if (pos.i >= lines.length) return {};
  return parseBlock(lines, pos, lines[pos.i].indent, errors);
}

function skipBlank(lines: Line[], pos: { i: number }): void {
  while (pos.i < lines.length && (lines[pos.i].text.trim() === '' || lines[pos.i].text.startsWith('#'))) pos.i++;
}

function parseBlock(lines: Line[], pos: { i: number }, indent: number, errors: string[]): unknown {
  skipBlank(lines, pos);
  if (pos.i >= lines.length) return null;
  const first = lines[pos.i];
  if (first.text === '-' || first.text.startsWith('- ')) return parseSeq(lines, pos, indent, errors);
  return parseMap(lines, pos, indent, errors);
}

function parseSeq(lines: Line[], pos: { i: number }, indent: number, errors: string[]): unknown[] {
  const out: unknown[] = [];
  while (pos.i < lines.length) {
    skipBlank(lines, pos);
    if (pos.i >= lines.length) break;
    const l = lines[pos.i];
    if (l.indent < indent || !(l.text === '-' || l.text.startsWith('- '))) break;
    if (l.indent > indent) {
      errors.push(`line ${l.no}: unexpected indentation`);
      pos.i++;
      continue;
    }
    const rest = stripComment(l.text.slice(1)).trim();
    pos.i++;
    if (rest === '') {
      skipBlank(lines, pos);
      out.push(pos.i < lines.length && lines[pos.i].indent > indent ? parseBlock(lines, pos, lines[pos.i].indent, errors) : null);
    } else if (/^[^'"[{][^:]*:(\s|$)/.test(rest)) {
      // "- key: value" → inline map item; following lines deeper than the dash belong to it.
      const itemIndent = l.indent + 2;
      const synthetic: Line[] = [{ indent: itemIndent, text: rest, raw: rest, no: l.no }];
      while (pos.i < lines.length && (lines[pos.i].indent >= itemIndent || lines[pos.i].text.trim() === '')) synthetic.push(lines[pos.i++]);
      out.push(parseMap(synthetic, { i: 0 }, itemIndent, errors));
    } else {
      out.push(parseScalar(rest));
    }
  }
  return out;
}

function parseMap(lines: Line[], pos: { i: number }, indent: number, errors: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  while (pos.i < lines.length) {
    skipBlank(lines, pos);
    if (pos.i >= lines.length) break;
    const l = lines[pos.i];
    if (l.indent < indent) break;
    if (l.indent > indent) {
      errors.push(`line ${l.no}: unexpected indentation`);
      pos.i++;
      continue;
    }
    const m = l.text.match(/^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^:#][^:]*?)\s*:(?:\s+|$)(.*)$/);
    if (!m) {
      errors.push(`line ${l.no}: expected "key: value"`);
      pos.i++;
      continue;
    }
    const key = String(parseScalar(m[1]));
    const rest = stripComment(m[2]).trim();
    pos.i++;
    if (rest === '' ) {
      skipBlank(lines, pos);
      const next = lines[pos.i];
      if (next && (next.indent > indent || (next.indent === indent && (next.text === '-' || next.text.startsWith('- '))))) {
        out[key] = parseBlock(lines, pos, next.indent, errors);
      } else out[key] = null;
    } else if (/^[|>](?:[+-]?\d*|\d*[+-]?)$/.test(rest)) {
      out[key] = parseBlockScalar(lines, pos, indent, rest);
    } else {
      // Plain multi-line scalar: continuation lines indented deeper than the key.
      let value = m[2].trim();
      const quoted = value.startsWith('"') || value.startsWith("'");
      const cont: string[] = [];
      while (pos.i < lines.length && lines[pos.i].indent > indent && lines[pos.i].text.trim() !== '' && !quoted) {
        cont.push(lines[pos.i].text.trim());
        pos.i++;
      }
      if (quoted && !closesQuote(value)) {
        // Multi-line quoted scalar.
        while (pos.i < lines.length && !closesQuote(value)) value += ' ' + lines[pos.i++].text.trim();
      }
      if (cont.length) value = [stripComment(value), ...cont].join(' ');
      out[key] = parseScalar(quoted ? value : stripComment(value));
    }
  }
  return out;
}

function closesQuote(v: string): boolean {
  const q = v[0];
  if (q === "'") return v.slice(1).replace(/''/g, '').includes("'");
  let esc = false;
  for (let i = 1; i < v.length; i++) {
    if (esc) esc = false;
    else if (v[i] === '\\') esc = true;
    else if (v[i] === '"') return true;
  }
  return false;
}

function parseBlockScalar(lines: Line[], pos: { i: number }, parentIndent: number, header: string): string {
  const folded = header[0] === '>';
  const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip';
  // An explicit indentation indicator (`|2`, `>-3`) fixes the block indentation relative to the parent.
  const indicator = /[1-9]/.exec(header);
  const body: string[] = [];
  let blockIndent = indicator ? parentIndent + Number(indicator[0]) : -1;
  while (pos.i < lines.length) {
    const l = lines[pos.i];
    if (l.text.trim() === '') {
      body.push('');
      pos.i++;
      continue;
    }
    if (l.indent <= parentIndent) break;
    if (blockIndent < 0) blockIndent = l.indent;
    body.push(l.raw.slice(Math.min(blockIndent, l.indent)));
    pos.i++;
  }
  // Trailing blank lines that belong to the next key are not ours.
  let trailing = 0;
  while (body.length && body[body.length - 1] === '') {
    body.pop();
    trailing++;
  }
  let text: string;
  if (folded) {
    // YAML line folding: a break between two non-empty, non-more-indented lines becomes a space;
    // otherwise breaks are kept, and each blank line inside the block is one newline.
    text = '';
    let blanks = 0;
    let prev: string | null = null;
    const more = (l: string) => /^[ \t]/.test(l);
    for (const line of body) {
      if (line === '') {
        blanks++;
        continue;
      }
      if (prev === null) text = '\n'.repeat(blanks) + line;
      else if (more(line) || more(prev)) text += '\n'.repeat(blanks + 1) + line;
      else text += blanks ? '\n'.repeat(blanks) + line : ' ' + line;
      prev = line;
      blanks = 0;
    }
  } else text = body.join('\n');
  if (!body.length) return chomp === 'keep' ? '\n'.repeat(trailing) : '';
  if (chomp === 'strip') return text;
  if (chomp === 'keep') return text + '\n'.repeat(trailing + 1);
  return text + '\n';
}

export function parseScalar(raw: string): unknown {
  const v = raw.trim();
  if (v === '') return '';
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('[') && v.endsWith(']')) return splitFlow(v.slice(1, -1)).map((x) => parseScalar(x));
  if (v.startsWith('{') && v.endsWith('}')) {
    const o: Record<string, unknown> = {};
    for (const part of splitFlow(v.slice(1, -1))) {
      const idx = part.indexOf(':');
      if (idx < 0) continue;
      o[String(parseScalar(part.slice(0, idx)))] = parseScalar(part.slice(idx + 1));
    }
    return o;
  }
  if (/^(true|True|TRUE)$/.test(v)) return true;
  if (/^(false|False|FALSE)$/.test(v)) return false;
  if (/^(null|Null|NULL|~)$/.test(v)) return null;
  if (/^[-+]?\d+$/.test(v) && Number.isSafeInteger(Number(v))) return Number(v);
  if (/^[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?$/.test(v)) return Number(v);
  return v;
}

function splitFlow(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let q: string | null = null;
  let cur = '';
  for (const c of s) {
    if (q) {
      cur += c;
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function needsQuote(s: string): boolean {
  return s === '' || /^[\s]|[\s]$|^[-?:,[\]{}#&*!|>'"%@`]|: | #|[\n\r\t]/.test(s) || /^(true|false|null|~|[-+]?\d+(\.\d+)?)$/i.test(s);
}

function scalarToYaml(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  const s = String(v);
  return needsQuote(s) ? JSON.stringify(s) : s;
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const yamlKey = (k: string) => (needsQuote(k) ? JSON.stringify(k) : k);

/** One `key: value` entry at `depth`, recursing so nested lists and maps keep their shape. */
function emitKey(key: string, value: unknown, depth: number, out: string[]): void {
  const pad = '  '.repeat(depth);
  if (Array.isArray(value) && value.length) {
    out.push(`${pad}${yamlKey(key)}:`);
    for (const item of value) emitItem(item, depth + 1, out);
  } else if (isMap(value) && Object.keys(value).length) {
    out.push(`${pad}${yamlKey(key)}:`);
    for (const [k, v] of Object.entries(value)) emitKey(k, v, depth + 1, out);
  } else out.push(`${pad}${yamlKey(key)}: ${Array.isArray(value) ? '[]' : isMap(value) ? '{}' : scalarToYaml(value)}`);
}

/** One `- item` of a block sequence at `depth`; a map item keeps its first key on the dash line. */
function emitItem(item: unknown, depth: number, out: string[]): void {
  const pad = '  '.repeat(depth);
  if (isMap(item) && Object.keys(item).length) {
    const lines: string[] = [];
    for (const [k, v] of Object.entries(item)) emitKey(k, v, depth + 1, lines);
    lines[0] = `${pad}- ${lines[0].slice(pad.length + 2)}`;
    out.push(...lines);
  } else if (Array.isArray(item) && item.length) {
    out.push(`${pad}-`);
    for (const it of item) emitItem(it, depth + 1, out);
  } else out.push(`${pad}- ${Array.isArray(item) ? '[]' : isMap(item) ? '{}' : scalarToYaml(item)}`);
}

/** Serialize a record (scalars, lists and maps, nested to any depth) as a frontmatter block + body. */
export function stringifyFrontmatter(data: Record<string, unknown>, body: string): string {
  const out: string[] = ['---'];
  for (const [k, v] of Object.entries(data)) if (v !== undefined) emitKey(k, v, 0, out);
  out.push('---');
  return `${out.join('\n')}\n${body.startsWith('\n') ? body.slice(1) : body}`;
}

/** Coerce a frontmatter value into a string list ("a b", "a, b", [a, b]). */
export function asStringList(v: unknown, splitSpaces = false): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  const s = String(v).trim();
  if (!s) return [];
  if (s.includes(',')) return s.split(',').map((x) => x.trim()).filter(Boolean);
  // Space-separated only when items don't contain parentheses with spaces (e.g. "Bash(git log:*) Read").
  if (splitSpaces) return s.match(/[^\s(]+(\([^)]*\))?/g) ?? [s];
  return [s];
}
