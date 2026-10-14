/**
 * apply_patch — the V4A patch format used by OpenAI Codex / GPT-5-family models.
 * Include it when driving those models; they are trained to emit this format.
 *
 * *** Begin Patch
 * *** Add File: path
 * +line
 * *** Update File: path
 * *** Move to: newpath        (optional)
 * @@ optional context header
 *  context
 * -removed
 * +added
 * *** Delete File: path
 * *** End Patch
 */
import { s } from '../core/schema.ts';
import type { Environment, Tool } from '../core/types.ts';
import { defineTool, fail, ok } from './define.ts';

type Hunk = { header: string; lines: Array<{ op: ' ' | '-' | '+'; text: string }> };
type FileOp =
  | { kind: 'add'; path: string; content: string }
  | { kind: 'delete'; path: string }
  | { kind: 'update'; path: string; moveTo?: string; hunks: Hunk[] };

export function parsePatch(patch: string): FileOp[] {
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && lines[i].trim() !== '*** Begin Patch') i++;
  if (i >= lines.length) throw new Error('patch must start with "*** Begin Patch"');
  i++;
  const ops: FileOp[] = [];
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '*** End Patch') return ops;
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^\*\*\* Add File: (.+)$/))) {
      i++;
      const content: string[] = [];
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        if (!lines[i].startsWith('+')) throw new Error(`Add File lines must start with "+" (line ${i + 1})`);
        content.push(lines[i].slice(1));
        i++;
      }
      ops.push({ kind: 'add', path: m[1].trim(), content: content.join('\n') + (content.length ? '\n' : '') });
    } else if ((m = line.match(/^\*\*\* Delete File: (.+)$/))) {
      ops.push({ kind: 'delete', path: m[1].trim() });
      i++;
    } else if ((m = line.match(/^\*\*\* Update File: (.+)$/))) {
      const op: FileOp = { kind: 'update', path: m[1].trim(), hunks: [] };
      i++;
      if (i < lines.length && lines[i].startsWith('*** Move to: ')) {
        op.moveTo = lines[i].slice('*** Move to: '.length).trim();
        i++;
      }
      let hunk: Hunk | null = null;
      while (i < lines.length && !(lines[i].startsWith('*** ') && !lines[i].startsWith('*** End of File'))) {
        const l = lines[i];
        if (l.startsWith('@@')) {
          hunk = { header: l.slice(2).trim(), lines: [] };
          op.hunks.push(hunk);
        } else if (l === '*** End of File') {
          /* marker ignored */
        } else {
          if (!hunk) {
            hunk = { header: '', lines: [] };
            op.hunks.push(hunk);
          }
          const c = l[0];
          if (c === ' ' || c === '-' || c === '+') hunk.lines.push({ op: c, text: l.slice(1) });
          else if (l === '') hunk.lines.push({ op: ' ', text: '' });
          else throw new Error(`invalid patch line ${i + 1}: ${JSON.stringify(l)}`);
        }
        i++;
      }
      ops.push(op);
    } else if (line.trim() === '') {
      i++;
    } else {
      throw new Error(`unexpected patch line ${i + 1}: ${JSON.stringify(line)}`);
    }
  }
  throw new Error('patch missing "*** End Patch"');
}

function findSeq(hay: string[], needle: string[], from: number): number {
  const norm = (x: string) => x.trimEnd();
  outer: for (let s0 = from; s0 <= hay.length - needle.length; s0++) {
    for (let k = 0; k < needle.length; k++) if (norm(hay[s0 + k]) !== norm(needle[k])) continue outer;
    return s0;
  }
  // loose pass: ignore all surrounding whitespace
  outer2: for (let s0 = from; s0 <= hay.length - needle.length; s0++) {
    for (let k = 0; k < needle.length; k++) if (hay[s0 + k].trim() !== needle[k].trim()) continue outer2;
    return s0;
  }
  return -1;
}

export function applyHunks(original: string, hunks: Hunk[], path: string): string {
  const hadTrailingNewline = original.endsWith('\n');
  let lines = original.split('\n');
  if (hadTrailingNewline) lines.pop();
  let cursor = 0;
  for (const h of hunks) {
    let anchor = -1;
    if (h.header) {
      const at = lines.findIndex((l, idx) => idx >= cursor && l.includes(h.header));
      if (at >= 0) cursor = anchor = at;
    }
    const oldSeq = h.lines.filter((l) => l.op !== '+').map((l) => l.text);
    const newSeq = h.lines.filter((l) => l.op !== '-').map((l) => l.text);
    if (oldSeq.length === 0) {
      // Pure insertion: the @@ anchor is the only locator, so insert right after it; with no
      // (matching) anchor, append.
      lines.splice(anchor >= 0 ? anchor + 1 : lines.length, 0, ...newSeq);
      if (anchor >= 0) cursor = anchor + 1 + newSeq.length;
      continue;
    }
    let at = findSeq(lines, oldSeq, cursor);
    if (at < 0) at = findSeq(lines, oldSeq, 0);
    if (at < 0) throw new Error(`hunk ${h.header ? `"@@ ${h.header}" ` : ''}did not match ${path}; context lines:\n${oldSeq.slice(0, 6).join('\n')}`);
    lines = [...lines.slice(0, at), ...newSeq, ...lines.slice(at + oldSeq.length)];
    cursor = at + newSeq.length;
  }
  return lines.join('\n') + (hadTrailingNewline ? '\n' : '');
}

export async function applyPatchToEnv(env: Environment, patch: string): Promise<string[]> {
  const ops = parsePatch(patch);
  // Compute everything first so a failing hunk leaves the tree untouched.
  const writes: Array<{ path: string; content?: string; delete?: boolean }> = [];
  for (const op of ops) {
    if (op.kind === 'add') {
      if (await env.exists(op.path)) throw new Error(`Add File: ${op.path} already exists`);
      writes.push({ path: op.path, content: op.content });
    } else if (op.kind === 'delete') {
      if (!(await env.exists(op.path))) throw new Error(`Delete File: ${op.path} does not exist`);
      writes.push({ path: op.path, delete: true });
    } else {
      const text = await env.readFile(op.path);
      const updated = applyHunks(text, op.hunks, op.path);
      if (op.moveTo) {
        writes.push({ path: op.moveTo, content: updated });
        writes.push({ path: op.path, delete: true });
      } else writes.push({ path: op.path, content: updated });
    }
  }
  for (const w of writes) {
    if (w.delete) {
      if (!env.deleteFile) throw new Error('environment does not support deletion');
      await env.deleteFile(w.path);
    } else await env.writeFile(w.path, w.content!);
  }
  return writes.map((w) => `${w.delete ? 'D' : 'M'} ${w.path}`);
}

export function applyPatchTool(): Tool {
  return defineTool<{ patch: string }>({
    name: 'apply_patch',
    description:
      'Apply a multi-file patch in the "*** Begin Patch" format. Supports "*** Add File:", "*** Update File:" (with optional "*** Move to:") using @@ hunks of " " context / "-" removed / "+" added lines, and "*** Delete File:". The patch is applied atomically.',
    inputSchema: s.object({ patch: s.string('Full patch text from "*** Begin Patch" to "*** End Patch"') }),
    async execute({ patch }, ctx) {
      try {
        const changed = await applyPatchToEnv(ctx.env, patch);
        return ok(`Patch applied:\n${changed.join('\n')}`, { filesChanged: changed.map((c) => ctx.env.resolve(c.slice(2))) });
      } catch (e) {
        return fail(`Patch failed (nothing applied): ${(e as Error).message}`);
      }
    },
  });
}
