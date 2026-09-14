/**
 * Artifact tracker — a deterministic record of what the agent touched.
 *
 * LLM summaries are weakest at the "artifact trail": every method scored
 * 2.2–2.5/5 on Factory's compaction probes (research/06 §3.5). So the harness
 * records files read/changed and commands run itself, and context strategies
 * inject this ground truth into summaries and handoffs instead of trusting the model.
 */
import type { HarnessPlugin, SessionHandle } from '../core/types.ts';

export interface ArtifactLog {
  changed: Map<string, { count: number; lastTurn: number; tool: string }>;
  read: Map<string, { lastTurn: number }>;
  commands: Array<{ command: string; exitCode?: number; turn: number }>;
}

const KEY = 'context.artifacts';

export function getArtifacts(session: SessionHandle): ArtifactLog {
  let a = session.state.get(KEY) as ArtifactLog | undefined;
  if (!a) {
    a = { changed: new Map(), read: new Map(), commands: [] };
    session.state.set(KEY, a);
  }
  return a;
}

export function renderArtifacts(a: ArtifactLog, cwd?: string, opts: { maxFiles?: number; maxCommands?: number } = {}): string {
  const rel = (p: string) => (cwd && p.startsWith(cwd + '/') ? p.slice(cwd.length + 1) : p);
  const changed = [...a.changed.entries()].sort((x, y) => y[1].lastTurn - x[1].lastTurn).slice(0, opts.maxFiles ?? 60);
  const cmds = a.commands.slice(-(opts.maxCommands ?? 15));
  const lines: string[] = [];
  if (changed.length) lines.push('Files modified (most recent first):', ...changed.map(([p, v]) => `- ${rel(p)} (${v.count}× via ${v.tool}, last turn ${v.lastTurn})`));
  if (cmds.length) lines.push('Recent commands:', ...cmds.map((c) => `- \`${c.command.slice(0, 160)}\`${c.exitCode !== undefined ? ` → exit ${c.exitCode}` : ''}`));
  return lines.join('\n');
}

export function artifactTracker(): HarnessPlugin {
  return {
    name: 'artifact-tracker',
    hooks: [
      {
        event: 'tool.result',
        name: 'artifacts:record',
        tier: 'observer',
        priority: 990,
        handler: ({ payload, session }) => {
          const a = getArtifacts(session);
          const meta = payload.result.meta ?? {};
          const files = (meta.filesChanged as string[] | undefined) ?? [];
          if (!payload.result.isError) for (const f of files) {
            const prev = a.changed.get(f);
            a.changed.set(f, { count: (prev?.count ?? 0) + 1, lastTurn: session.turn, tool: payload.call.name });
          }
          if (typeof meta.path === 'string' && !files.length) a.read.set(meta.path, { lastTurn: session.turn });
          const cmd = (payload.call.input as { command?: unknown })?.command;
          if (payload.call.name === 'bash' && typeof cmd === 'string') {
            a.commands.push({ command: cmd, exitCode: meta.exitCode as number | undefined, turn: session.turn });
            if (a.commands.length > 200) a.commands.shift();
          }
        },
      },
    ],
  };
}
