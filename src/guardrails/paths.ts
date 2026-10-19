/**
 * Path helpers shared by permission rules, Rule-of-Two sensitive paths and the
 * dangerous-command guard.
 *
 * Pattern syntax follows Claude Code permission rules (research/07 §4.1: "Read(path)/
 * Edit(path) use gitignore syntax with anchors (`//abs`, `~/`, `/relative-to-settings`,
 * `./`)"):
 *   //abs/path/**   absolute path
 *   ~/x             under the home directory
 *   /x              relative to the project root (the environment cwd)
 *   ./x or a/b      relative to the project root
 *   name / *.env    no slash: matches at any depth (gitignore)
 *   dir/            trailing slash: dir itself and everything under it
 * A pattern also matches everything beneath a matching directory. Globs come from
 * `globToRegExp` (tools/search.ts): `*` within a segment, `**` across segments.
 */
import path from 'node:path/posix';
import { globToRegExp } from '../tools/search.ts';

export function expandHome(p: string, home: string): string {
  return p.replace(/^~(?=\/|$)/, home).replace(/^\$\{?HOME\}?(?=\/|$)/, home);
}

export function isInside(abs: string, root: string): boolean {
  const r = root.replace(/\/+$/, '') || '/';
  return abs === r || abs.startsWith(r === '/' ? '/' : r + '/');
}

/** Compile a gitignore-style path pattern into a predicate over absolute paths. */
export function compilePathPattern(spec: string, cwd: string, home: string): (absPath: string) => boolean {
  const root = cwd.replace(/\/+$/, '');
  let abs: string;
  if (spec.startsWith('//')) abs = spec.slice(1);
  else if (spec === '~' || spec.startsWith('~/')) abs = home + spec.slice(1);
  else if (spec.startsWith('/')) abs = root + spec;
  else if (spec.startsWith('./')) abs = root + spec.slice(1);
  else if (!spec.replace(/\/$/, '').includes('/')) abs = `${root}/**/${spec}`;
  else abs = `${root}/${spec}`;
  // `dir/` names a directory: match the entry itself (the ancestor walk below covers what is under it).
  if (abs.endsWith('/')) abs = abs.replace(/\/+$/, '') || '/';
  const re = globToRegExp(abs.replace(/\/{2,}/g, '/'));
  return (target: string) => {
    for (let a = path.normalize(target); ; a = path.dirname(a)) {
      if (re.test(a)) return true;
      if (a === '/' || a === '.' || a === '') return false;
    }
  };
}

/** Paths a file tool call touches (read/write/edit/multi_edit/notebook/apply_patch/glob/grep/ls inputs). */
export function toolPaths(name: string, input: unknown): string[] {
  if (!input || typeof input !== 'object') return [];
  const i = input as Record<string, unknown>;
  const out: string[] = [];
  if (typeof i.patch === 'string' && (name === 'apply_patch' || i.patch.includes('*** Begin Patch'))) {
    for (const m of i.patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) out.push((m[1] ?? m[2]).trim());
  }
  for (const k of ['path', 'file_path', 'notebook_path', 'filePath', 'directory', 'dir']) if (typeof i[k] === 'string') out.push(i[k] as string);
  if (Array.isArray(i.paths)) for (const p of i.paths) if (typeof p === 'string') out.push(p);
  return out;
}
