/**
 * Named tools addable to a spec via `tools.add`. Kept in its own module so both
 * the builder and component modules can register tools without import cycles.
 */
import type { Tool } from '../core/types.ts';
import type { ModelProfile } from './profiles.ts';
import { readTool, writeTool, editTool, multiEditTool, listTool } from '../tools/fs.ts';
import { applyPatchTool } from '../tools/apply-patch.ts';
import { bashTool, backgroundShellTools } from '../tools/shell.ts';
import { globTool, grepTool } from '../tools/search.ts';

export const EXTRA_TOOLS: Record<string, (profile: ModelProfile) => Tool[]> = {
  read: () => [readTool()],
  write: (p) => [writeTool({ requireRead: p.readBeforeEdit })],
  edit: (p) => [editTool({ requireRead: p.readBeforeEdit })],
  multi_edit: (p) => [multiEditTool({ requireRead: p.readBeforeEdit })],
  apply_patch: () => [applyPatchTool()],
  ls: () => [listTool()],
  glob: () => [globTool()],
  grep: () => [grepTool()],
  bash: () => [bashTool()],
  bash_background: () => backgroundShellTools(),
};

export function registerTool(name: string, make: (profile: ModelProfile) => Tool[]): void {
  EXTRA_TOOLS[name] = make;
}
