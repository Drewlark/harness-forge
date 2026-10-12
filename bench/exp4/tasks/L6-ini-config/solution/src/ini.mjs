// INI parsing. See SPEC.md, section 1.
import { ConfigError } from './errors.mjs';

const SECTION_HEADER = /^\[\s*([A-Za-z0-9_-]+)\s*\]$/;
const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const ESCAPES = { '\\': '\\', '"': '"', n: '\n', t: '\t' };

/** Removes an inline comment from unquoted value text and trims it. */
function stripComment(text) {
  for (let i = 0; i < text.length; i++) {
    if ((text[i] === '#' || text[i] === ';') && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trim();
  }
  return text.trim();
}

/** Parses a quoted value starting at text[0] (a quote). */
function parseQuoted(text, fail) {
  const q = text[0];
  let out = '';
  let i = 1;
  for (;;) {
    if (i >= text.length) fail('unterminated string');
    const c = text[i];
    if (c === q) break;
    if (c === '\\' && q === '"') {
      const next = text[i + 1];
      if (next === undefined) fail('unterminated string');
      if (!Object.hasOwn(ESCAPES, next)) fail(`invalid escape \\${next}`);
      out += ESCAPES[next];
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  const after = text.slice(i + 1).trim();
  if (after && after[0] !== '#' && after[0] !== ';') fail('unexpected text after string');
  return out;
}

/** Parses INI text into a config: { section: { key: string | string[] } }. */
export function parseIni(text, file = '<input>') {
  if (text.startsWith('﻿')) text = text.slice(1);
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  const config = {};
  let section = 'main';

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const fail = (reason) => {
      throw new ConfigError(reason, { file, line: lineNo });
    };
    const line = lines[i].trim();
    if (line === '' || line[0] === '#' || line[0] === ';') continue;

    if (line[0] === '[') {
      const m = SECTION_HEADER.exec(line);
      if (!m) fail('invalid section header');
      section = m[1].toLowerCase();
      config[section] ??= {};
      continue;
    }

    const eq = line.indexOf('=');
    if (eq < 0) fail('expected key = value');
    let name = line.slice(0, eq).trim();
    const isList = name.endsWith('[]');
    if (isList) name = name.slice(0, -2);
    if (!KEY_NAME.test(name)) fail('invalid key');
    const key = name.toLowerCase();

    const raw = line.slice(eq + 1).trim();
    let value;
    if (raw[0] === '"' || raw[0] === "'") {
      value = parseQuoted(raw, fail);
    } else {
      let piece = stripComment(raw);
      const pieces = [];
      while (piece.endsWith('\\')) {
        pieces.push(piece.slice(0, -1).trim());
        i++;
        if (i >= lines.length) fail('continuation at end of input');
        piece = stripComment(lines[i].trim());
      }
      pieces.push(piece);
      value = pieces.filter(Boolean).join(' ');
    }

    const entries = (config[section] ??= {});
    const existing = Object.hasOwn(entries, key) ? entries[key] : undefined;
    if (isList) {
      if (typeof existing === 'string') fail(`cannot mix ${key} and ${key}[]`);
      (entries[key] ??= []).push(value);
    } else {
      if (Array.isArray(existing)) fail(`cannot mix ${key} and ${key}[]`);
      if (existing !== undefined) fail(`duplicate key ${key}`);
      entries[key] = value;
    }
  }
  return config;
}
