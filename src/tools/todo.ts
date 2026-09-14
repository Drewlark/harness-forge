/**
 * Todo list / plan tracking — an attention anchor for long tasks.
 * The list lives in session state (and optionally a file so it survives
 * context resets and is visible to verifiers / outer loops).
 */
import { s } from '../core/schema.ts';
import type { HarnessPlugin, SessionHandle, Tool } from '../core/types.ts';
import { defineTool, ok } from './define.ts';

export type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'blocked' | 'cancelled';
export interface TodoItem {
  id: string;
  content: string;
  status: TodoStatus;
  notes?: string;
}

const KEY = 'todo.items';

export function getTodos(session: SessionHandle): TodoItem[] {
  return (session.state.get(KEY) as TodoItem[] | undefined) ?? [];
}

export function renderTodos(items: TodoItem[]): string {
  if (!items.length) return '(no todos)';
  const mark: Record<TodoStatus, string> = { pending: '[ ]', in_progress: '[~]', completed: '[x]', blocked: '[!]', cancelled: '[-]' };
  return items.map((t) => `${mark[t.status]} ${t.id}. ${t.content}${t.notes ? ` — ${t.notes}` : ''}`).join('\n');
}

export function todoTool(opts: { file?: string } = {}): Tool {
  return defineTool<{ todos: TodoItem[] }>({
    name: 'todo_write',
    description:
      'Create or replace your task list. Use it for any task with 3+ steps: break work into concrete items, keep exactly one item in_progress, mark items completed immediately when done, and add newly discovered work. The full list is replaced on each call.',
    inputSchema: s.object({
      todos: s.array(
        s.object({
          id: s.string('Short stable id, e.g. "1" or "tests"'),
          content: s.string('Imperative description of the step'),
          status: s.enum(['pending', 'in_progress', 'completed', 'blocked', 'cancelled'] as const),
          notes: s.optional(s.string()),
        }),
      ),
    }),
    annotations: { readOnly: false, parallelSafe: false },
    async execute({ todos }, ctx) {
      ctx.session.state.set(KEY, todos);
      if (opts.file) await ctx.env.writeFile(opts.file, `# Task list\n\n${renderTodos(todos)}\n`);
      const open = todos.filter((t) => t.status === 'pending' || t.status === 'in_progress').length;
      return ok(`Todo list updated (${todos.length} items, ${open} open):\n${renderTodos(todos)}`);
    },
  });
}

/**
 * Planning plugin: todo tool + periodic recitation of the list (Manus-style
 * "recitation" pushes the plan into recent attention on long runs). Reminders
 * are appended, never spliced, so caching is unaffected.
 */
export function planningPlugin(opts: { file?: string; reciteEveryTurns?: number; nudgeIfNoPlanAfterTurns?: number } = {}): HarnessPlugin {
  const every = opts.reciteEveryTurns ?? 8;
  const nudgeAfter = opts.nudgeIfNoPlanAfterTurns ?? 4;
  let lastRecitedTurn = 0;
  let nudged = false;
  return {
    name: 'planning',
    tools: [todoTool({ file: opts.file })],
    systemSections: [
      {
        id: 'planning',
        order: 300,
        text: 'Use todo_write to plan multi-step work and keep it current. Before finishing, make sure every item is completed or explicitly cancelled with a reason.',
      },
    ],
    hooks: [
      {
        event: 'turn.end',
        name: 'planning:recite',
        priority: 800,
        handler: ({ payload, session }) => {
          const todos = getTodos(session);
          if (!todos.length) {
            if (!nudged && payload.turn >= nudgeAfter && payload.toolCalls > 0) {
              nudged = true;
              return { addContext: 'This task is taking several steps. Consider writing a todo list with todo_write to track progress.' };
            }
            return;
          }
          if (payload.turn - lastRecitedTurn >= every) {
            lastRecitedTurn = payload.turn;
            return { addContext: `Current task list:\n${renderTodos(todos)}` };
          }
        },
      },
    ],
  };
}
