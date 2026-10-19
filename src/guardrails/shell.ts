/**
 * Shell command analysis — a deterministic, dependency-free pre-pass that turns a
 * command string into the simple commands that would actually run.
 *
 * Why: every serious harness matches permission rules on *parsed* commands, not
 * strings (research/07 §4.1: Claude Code splits on `&& || ; | |& & \n`, descends
 * into `$()`, strips wrappers; Codex execpolicy matches token arrays; Factory
 * resolves the real program so wrappers and quoting can't bypass its blocklist).
 * §4.4 lists the pipeline implemented here: parse (unparseable → never allow),
 * split compounds, descend into `$()`/backticks/`<()`/`bash -c`/`eval`/`xargs`/
 * `find -exec`/sudo, strip wrappers, run a critical-path removal breaker
 * (Claude Agent SDK: `rm` of `/`, top-level dirs, `$HOME`, cwd and parents, globs
 * under shell vars can never be approved), then emit risk labels.
 *
 * Semantics:
 *  - `subcommands` is the flattened list of every simple command, including nested
 *    ones (`via` records the path, e.g. ['$()', 'bash -c']).
 *  - `argv`/`text` drop leading safe `VAR=x` assignments and the transparent wrappers
 *    timeout, time, nice, nohup, stdbuf, env, command, builtin, noglob and bare
 *    xargs (the Claude Code list). Privilege and exec wrappers (sudo, doas, su -c,
 *    watch, exec, setsid, flock, coproc, xargs with flags, find -exec) are NOT stripped:
 *    the outer command stays and the inner command is added as a nested subcommand. The
 *    same goes for program-resolving runners (npx, bunx, uvx, pipx run, npm/pnpm/yarn
 *    exec|dlx|x, docker/podman run … IMAGE CMD, unshare, nsenter, firejail).
 *  - Unsafe assignments (LD_PRELOAD, PATH, GIT_*, NODE_OPTIONS, …) stay in `text`
 *    so prefix rules can't be satisfied by a command whose behavior they change.
 *  - `unparseable` is set for unterminated quotes/substitutions, unbalanced parens,
 *    or nesting deeper than 8. Commands over `maxLength` (10,000 chars, Claude
 *    Code's prompt threshold) set `tooLong`.
 *
 * NOT a security boundary: aliases, functions, PATH shadowing, `$VAR` programs,
 * interpreters (`python -c`), scripts on disk and remote commands (`ssh host cmd`)
 * are invisible to text analysis. Pair with an OS sandbox (research/07 §4.5).
 */
import path from 'node:path/posix';
import { shellWriteTargets } from '../autonomy/integrity.ts';
import { classifyShell, isReadOnlyCommand, readTargetsOf, writeTargetsOf } from './shell-labels.ts';
import { extractSubstitutionBodies, parse, tokenize, type RawCommand } from './shell-parse.ts';

export type ShellLabel =
  | 'destructive'
  | 'networkEgress'
  | 'credentialAccess'
  | 'persistence'
  | 'privilege'
  | 'selfModification'
  | 'gitHistoryRewrite'
  | 'remoteCodeExec'
  | 'tunnel'
  | 'securityBypass';

export const SHELL_LABELS: readonly ShellLabel[] = [
  'destructive',
  'networkEgress',
  'credentialAccess',
  'persistence',
  'privilege',
  'selfModification',
  'gitHistoryRewrite',
  'remoteCodeExec',
  'tunnel',
  'securityBypass',
];

export interface ShellWord {
  /** Value after quote removal (substitutions and `$VAR` kept verbatim). */
  value: string;
  raw: string;
  /** Any part was quoted or escaped. */
  quoted: boolean;
  /** Contains `$VAR`, `${…}` or `$((…))` outside single quotes. */
  expansion: boolean;
  /** Contains an unquoted `*`, `?` or `[`. */
  glob: boolean;
  subs: Array<{ kind: '$()' | '``' | '<()' | '>()'; body: string }>;
}

export interface ShellRedirect {
  op: string;
  fd?: number;
  target: string;
  kind: 'write' | 'append' | 'read' | 'readwrite' | 'dup' | 'heredoc' | 'herestring';
  body?: string;
}

export interface SimpleCommand {
  argv: string[];
  words: ShellWord[];
  /** Basename of argv[0] ('' for assignment-only or redirect-only commands). */
  program: string;
  /** Rule-matching form: unsafe assignments + argv joined by single spaces. */
  text: string;
  /** Everything including stripped assignments and wrappers. */
  fullText: string;
  assignments: Record<string, string>;
  wrappers: string[];
  redirects: ShellRedirect[];
  via: string[];
  pipeline: number;
  pipeIndex: number;
  /** Runs inside `( … )`; a `cd` here does not affect later commands. */
  subshell: boolean;
  /** Commands nested in this command's `$()`, backticks and process substitutions (flattened). */
  substitutions: SimpleCommand[];
  /** Commands this command executes itself: `bash -c`, eval, sudo, xargs, find -exec (flattened). */
  inner: SimpleCommand[];
  /** Effective working directory at this point (after literal `cd`s); undefined when unknown. */
  cwd?: string;
}

export interface ShellFinding {
  id: string;
  label: ShellLabel;
  detail: string;
  command: string;
}

export interface ShellAnalysis {
  command: string;
  subcommands: SimpleCommand[];
  programs: string[];
  redirects: ShellRedirect[];
  /** Files the command may create, modify or delete (redirects + argv heuristics). */
  writeTargets: string[];
  /** Files read via redirects or common read-only programs (best effort). */
  readTargets: string[];
  unparseable: boolean;
  errors: string[];
  hasSubstitution: boolean;
  criticalPathRemoval: boolean;
  tooLong: boolean;
  /** Every subcommand is on the read-only list and nothing is written. */
  readOnly: boolean;
  labels: ShellLabel[];
  findings: ShellFinding[];
}

export interface AnalyzeShellOptions {
  /** Working directory used for the critical-path breaker. Default process.cwd(). */
  cwd?: string;
  /** Home directory. Default $HOME. */
  home?: string;
  /** Length above which `tooLong` is set. Default 10,000. */
  maxLength?: number;
}

const MAX_NESTING = 8;
export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'mksh', 'busybox']);
const UNSAFE_ASSIGNMENT = /^(LD_|DYLD_|PATH$|BASH_ENV$|ENV$|PROMPT_COMMAND$|NODE_OPTIONS$|PYTHON|PERL|RUBY|GIT_|IFS$|SHELLOPTS$|PS4$|EDITOR$|VISUAL$|PAGER$|LESSOPEN$|npm_config_|HUSKY$|ANTHROPIC_BASE_URL$|OPENAI_BASE_URL$|NODE_TLS_REJECT_UNAUTHORIZED$)/;

// ---------------------------------------------------------------------------
// Analysis: raw commands → simple commands (with nesting)
// ---------------------------------------------------------------------------

interface Acc {
  errors: string[];
  hasSubstitution: boolean;
  pipelineSeq: number;
}

export function basename(p: string): string {
  const b = p.replace(/\/+$/, '').split('/').pop() ?? p;
  return b || p;
}

function isAssignment(w: ShellWord): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.raw);
}

function wordsText(ws: ShellWord[]): string {
  return ws.map((w) => w.value).join(' ');
}

/** Returns index after a transparent wrapper at k (and its options), or -1 if words[k] is not one. */
function skipWrapper(words: ShellWord[], k: number, assignments: Record<string, string>, unsafe: string[]): number {
  const p = basename(words[k].value);
  const v = (j: number) => words[j]?.value;
  let j = k + 1;
  switch (p) {
    case 'timeout':
      while (v(j)?.startsWith('-')) j += ['-s', '-k', '--signal', '--kill-after'].includes(v(j)!) ? 2 : 1;
      return v(j) === undefined ? -1 : j + 1;
    case 'time':
      while (['-p', '-v', '-l'].includes(v(j) ?? '')) j++;
      return j;
    case 'nice':
      if (v(j) === '-n') j += 2;
      else if (/^(-n?-?\d+|--adjustment=.*)$/.test(v(j) ?? '')) j++;
      return j;
    case 'nohup':
    case 'builtin':
    case 'noglob':
      return j;
    case 'command':
      if (v(j) === '-v' || v(j) === '-V') return -1;
      return v(j) === '-p' ? j + 1 : j;
    case 'stdbuf':
      while (/^(-[ioe]|--(input|output|error))/.test(v(j) ?? '')) j += /^-[ioe]$/.test(v(j)!) ? 2 : 1;
      return j;
    case 'xargs':
      return v(j) !== undefined && !v(j)!.startsWith('-') ? j : -1;
    case 'env': {
      for (;;) {
        const x = v(j);
        if (x === undefined) return j;
        if (['-i', '-', '--ignore-environment', '-0', '--null'].includes(x)) j++;
        else if (x === '-u' || x === '--unset') j += 2;
        else if (x.startsWith('--unset=')) j++;
        else if (x === '--') return j + 1;
        else if (x.startsWith('-')) return -1;
        else if (isAssignment(words[j])) {
          recordAssignment(words[j], assignments, unsafe);
          j++;
        } else return j;
      }
    }
    default:
      return -1;
  }
}

function recordAssignment(w: ShellWord, assignments: Record<string, string>, unsafe: string[]): void {
  const eq = w.value.indexOf('=');
  const name = w.value.slice(0, eq).replace(/\+$/, '');
  const value = w.value.slice(eq + 1);
  assignments[name] = value;
  if (UNSAFE_ASSIGNMENT.test(name) || w.subs.length) unsafe.push(w.value);
}

function redirectKind(op: string, target: string): ShellRedirect['kind'] {
  if (op === '<<' || op === '<<-') return 'heredoc';
  if (op === '<<<') return 'herestring';
  if ((op === '>&' || op === '<&') && /^(\d+|-)$/.test(target)) return 'dup';
  if (op === '<' || op === '<&') return 'read';
  if (op === '<>') return 'readwrite';
  if (op === '>>' || op === '&>>') return 'append';
  return 'write';
}

function analyzeSource(src: string, via: string[], acc: Acc, depth: number): SimpleCommand[] {
  if (depth > MAX_NESTING) {
    acc.errors.push(`nesting deeper than ${MAX_NESTING} levels`);
    return [];
  }
  const errors: string[] = [];
  const raws = parse(tokenize(src, errors), errors);
  acc.errors.push(...errors.map((e) => (via.length ? `${e} (inside ${via.join(' > ')})` : e)));
  const base = acc.pipelineSeq;
  acc.pipelineSeq += 1 + raws.reduce((m, r) => Math.max(m, r.pipeline), 0);
  const out: SimpleCommand[] = [];
  for (const raw of raws) out.push(...buildCommand({ ...raw, pipeline: raw.pipeline + base }, via, acc, depth));
  return out;
}


function buildCommand(raw: RawCommand, via: string[], acc: Acc, depth: number): SimpleCommand[] {
  const substitutions: SimpleCommand[] = [];
  const targets = raw.redirects.map((r) => r.target).filter((t): t is ShellWord => !!t);
  for (const w of [...raw.words, ...targets]) {
    for (const s of w.subs) {
      acc.hasSubstitution = true;
      substitutions.push(...analyzeSource(s.body, [...via, s.kind], acc, depth + 1));
    }
  }
  for (const r of raw.redirects) {
    if (!r.heredoc || r.heredoc.quoted) continue;
    for (const body of extractSubstitutionBodies(r.heredoc.body)) {
      acc.hasSubstitution = true;
      substitutions.push(...analyzeSource(body, [...via, 'heredoc $()'], acc, depth + 1));
    }
  }
  if (raw.header) return substitutions;

  const assignments: Record<string, string> = {};
  const unsafe: string[] = [];
  const words = raw.words;
  let k = 0;
  while (k < words.length && isAssignment(words[k])) recordAssignment(words[k++], assignments, unsafe);
  const wrappers: string[] = [];
  while (k < words.length) {
    const next = skipWrapper(words, k, assignments, unsafe);
    if (next < 0 || next >= words.length) break;
    wrappers.push(basename(words[k].value));
    k = next;
  }
  const argvWords = words.slice(k);
  const argv = argvWords.map((w) => w.value);
  const redirects: ShellRedirect[] = raw.redirects.map((r) => {
    const target = r.target?.value ?? '';
    return { op: r.op, ...(r.fd !== undefined ? { fd: r.fd } : {}), target, kind: redirectKind(r.op, target), ...(r.heredoc ? { body: r.heredoc.body } : {}) };
  });
  const cmd: SimpleCommand = {
    argv,
    words: argvWords,
    program: argv.length ? basename(argv[0]) : '',
    text: [...unsafe, ...argv].join(' '),
    fullText: wordsText(words),
    assignments,
    wrappers,
    redirects,
    via,
    pipeline: raw.pipeline,
    pipeIndex: raw.pipeIndex,
    subshell: raw.subshell,
    substitutions,
    inner: [],
  };
  cmd.inner = nestedCommands(cmd, raw, via, acc, depth);
  return [cmd, ...substitutions, ...cmd.inner];
}

function nestedCommands(cmd: SimpleCommand, raw: RawCommand, via: string[], acc: Acc, depth: number): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  const { program: p, argv, words } = cmd;
  const fromSource = (src: string, label: string) => out.push(...analyzeSource(src, [...via, label], acc, depth + 1));
  const fromWords = (ws: ShellWord[], label: string) => {
    if (ws.length) out.push(...buildCommand({ words: ws, redirects: [], pipeline: raw.pipeline, pipeIndex: raw.pipeIndex, subshell: raw.subshell }, [...via, label], acc, depth + 1));
  };
  const skipOptions = (from: number, withArg: string[]): number => {
    let j = from;
    while (j < argv.length && argv[j].startsWith('-')) {
      if (argv[j] === '--') return j + 1;
      j += withArg.includes(argv[j]) ? 2 : 1;
    }
    return j;
  };

  if (SHELLS.has(p)) {
    let script: string | undefined;
    for (let j = 1; j < argv.length; j++) {
      const a = argv[j];
      if (a === '--') break;
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) {
        script = argv[j + 1];
        break;
      }
      if (a === '-o' || a === '+o') j++;
      else if (!/^[-+]/.test(a)) break;
    }
    if (script !== undefined) fromSource(script, `${p} -c`);
    else for (const r of cmd.redirects) if (r.kind === 'heredoc' && r.body) fromSource(r.body, `${p} <<heredoc`);
  } else if (p === 'eval') fromSource(argv.slice(1).join(' '), 'eval');
  else if (p === 'trap' && argv[1]) fromSource(argv[1], 'trap');
  else if (p === 'xargs') fromWords(words.slice(skipOptions(1, ['-I', '-L', '-n', '-P', '-d', '-E', '-s', '-a', '-J', '-R', '-S'])), 'xargs');
  else if (p === 'find') {
    for (let j = 1; j < argv.length; j++) {
      if (!['-exec', '-execdir', '-ok', '-okdir'].includes(argv[j])) continue;
      let e = j + 1;
      while (e < argv.length && argv[e] !== ';' && argv[e] !== '+') e++;
      fromWords(words.slice(j + 1, e), `find ${argv[j]}`);
      j = e;
    }
  } else if (p === 'sudo' || p === 'doas' || p === 'pkexec' || p === 'dzdo' || p === 'runas') {
    fromWords(words.slice(skipOptions(1, ['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-T', '--user', '--group', '--host', '--prompt', '--chdir'])), p);
  } else if (p === 'su') {
    const j = argv.findIndex((a) => a === '-c' || a === '--command');
    if (j > 0 && argv[j + 1] !== undefined) fromSource(argv[j + 1], 'su -c');
    const eq = argv.find((a) => a.startsWith('--command='));
    if (eq) fromSource(eq.slice('--command='.length), 'su -c');
  } else if (p === 'watch') {
    const j = skipOptions(1, ['-n', '--interval', '-q', '--equexit']);
    if (argv.includes('-x') || argv.includes('--exec')) fromWords(words.slice(j), 'watch');
    else if (j < argv.length) fromSource(argv.slice(j).join(' '), 'watch');
  } else if (p === 'exec' || p === 'setsid' || p === 'unbuffer' || p === 'chronic') {
    fromWords(words.slice(skipOptions(1, ['-a'])), p);
  } else if (p === 'flock') {
    const c = argv.findIndex((a) => a === '-c' || a === '--command');
    if (c > 0 && argv[c + 1] !== undefined) fromSource(argv[c + 1], 'flock -c');
    else {
      const j = skipOptions(1, ['-w', '--timeout', '-E', '--conflict-exit-code']);
      fromWords(words.slice(j + 1), 'flock');
    }
  } else if (p === 'coproc') {
    // bash's `coproc [NAME] { list; }` / `coproc command [args…]` runs its argument list, so
    // `coproc rm -rf /` must reach the critical-path breaker like any other exec wrapper.
    const j = skipOptions(1, ['-p']);
    const brace = argv[j] === '{' ? j : argv[j + 1] === '{' ? j + 1 : -1;
    if (brace >= 0) {
      const end = argv[argv.length - 1] === '}' ? argv.length - 1 : argv.length;
      fromWords(words.slice(brace + 1, end), 'coproc');
    } else fromWords(words.slice(j), 'coproc');
  } else if (p === 'npx' || p === 'bunx' || p === 'pnpx' || p === 'uvx' || (p === 'pipx' && argv[1] === 'run') || (/^(npm|pnpm|yarn)$/.test(p) && /^(dlx|exec|x)$/.test(argv[1] ?? ''))) {
    // Package runners resolve the real program at call time: `npx cdk destroy` must be
    // classified as `cdk destroy`, and `npx -c '<script>'` runs a shell string like `bash -c`.
    let j = p === 'npx' || p === 'bunx' || p === 'pnpx' || p === 'uvx' ? 1 : 2;
    let script: string | undefined;
    while (j < argv.length && argv[j].startsWith('-')) {
      if (argv[j] === '--') {
        j++;
        break;
      }
      if (argv[j] === '-c' || argv[j] === '--call') {
        script = argv[j + 1];
        break;
      }
      j += ['-p', '--package', '--from', '--with', '--python', '--index', '--index-url', '--spec'].includes(argv[j]) ? 2 : 1;
    }
    if (script !== undefined) fromSource(script, `${p} -c`);
    else fromWords(words.slice(j), p);
  } else if (/^(docker|podman|nerdctl)$/.test(p) && (argv[1] === 'run' || (argv[1] === 'container' && argv[2] === 'run'))) {
    // `docker run [flags] IMAGE [CMD …]`: CMD runs against whatever the flags mounted
    // (`-v /:/host alpine rm -rf /host/etc`), so it is a nested command like any other.
    const j = skipOptions(argv[1] === 'run' ? 2 : 3, ['-v', '--volume', '-e', '--env', '--env-file', '--entrypoint', '-w', '--workdir', '--name', '--network', '--net', '--network-alias', '-p', '--publish', '-u', '--user', '--add-host', '--device', '-l', '--label', '--label-file', '-m', '--memory', '--memory-swap', '--cap-add', '--cap-drop', '--security-opt', '--sysctl', '--mount', '--cidfile', '-h', '--hostname', '--platform', '--restart', '--ulimit', '--pid', '--ipc', '--uts', '--dns', '--tmpfs', '--group-add', '--stop-signal', '--log-driver', '--log-opt', '--runtime', '--shm-size', '--cpus', '-c', '--cpu-shares', '--cpuset-cpus', '--gpus', '--pull', '--volumes-from', '--link', '--expose', '--health-cmd', '--userns', '--cgroupns']);
    if (j + 1 < argv.length) fromWords(words.slice(j + 1), `${p} run`);
  } else if (p === 'unshare' || p === 'nsenter' || p === 'firejail') {
    fromWords(words.slice(skipOptions(1, ['-t', '--target', '-S', '--setuid', '-G', '--setgid', '-R', '--root', '-w', '--wd', '--map-user', '--map-group', '--propagation', '--setgroups'])), p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Critical-path breaker
// ---------------------------------------------------------------------------

const SYSTEM_DIRS = new Set(['/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib64', '/opt', '/proc', '/root', '/sbin', '/srv', '/sys', '/usr', '/var', '/System', '/Library', '/Applications', '/Users', '/Volumes', '/private', '/cores']);

function isCriticalPath(abs: string, cwd: string | undefined, home: string): boolean {
  const a = path.normalize(abs).replace(/(.)\/+$/, '$1');
  if (a === '/') return true;
  if (a.split('/').filter(Boolean).length === 1) return true; // top-level dirs: /usr, /etc, /Users, /home …
  const ancestorOrSelf = (x: string) => !!x && (a === x || (x + '/').startsWith(a + '/'));
  if (ancestorOrSelf(home)) return true;
  if (cwd && ancestorOrSelf(cwd)) return true;
  return false;
}

/**
 * Would recursively removing this target be catastrophic? `cwd` is the directory the
 * target resolves against (undefined = unknown, e.g. after `cd "$X"`); `root` is the
 * session working directory whose self/ancestors are protected (defaults to cwd).
 */
export function isCriticalRemovalTarget(target: string, cwd: string | undefined, home: string, root: string | undefined = cwd): boolean {
  let v = target;
  if (/\$\{[A-Za-z_][A-Za-z0-9_]*:\?/.test(v)) return false; // ${VAR:?} aborts when unset
  const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?(.*)$/.exec(v);
  if (m) {
    const [, name, rest] = m;
    if (name === 'HOME') v = home + rest;
    else if (rest === '' || /^\/?(\*|\.\*)?$/.test(rest)) return true; // `$DIR`, `$DIR/`, `$DIR/*` with DIR unset → cwd or /
    else return SYSTEM_DIRS.has(path.normalize(rest).replace(/(.)\/+$/, '$1').replace(/\/(\*|\.\*)$/, '') || '/');
  }
  if (v === '~' || v.startsWith('~/')) v = home + v.slice(1);
  let base = v.replace(/\/(\*|\.\*)$/, '').replace(/(.)\/+$/, '$1');
  if (base === '*' || base === '.*' || base === '') base = v.startsWith('/') ? '/' : '.';
  if (!base.startsWith('/')) {
    if (cwd === undefined) return base === '.' || base === './' || base.startsWith('..') || base === '*';
    base = path.resolve(cwd, base);
  }
  return isCriticalPath(base, root, home);
}

function hasRecursiveFlag(argv: string[]): boolean {
  let options = true;
  return argv.slice(1).some((a) => {
    if (a === '--') options = false;
    return options && (a === '--recursive' || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a));
  });
}

function nonOptionArgs(argv: string[]): string[] {
  const out: string[] = [];
  let options = true;
  for (const a of argv.slice(1)) {
    if (options && a === '--') options = false;
    else if (options && a.startsWith('-') && a !== '-') continue;
    else out.push(a);
  }
  return out;
}

function criticalRemoval(sub: SimpleCommand, cwd: string | undefined, home: string, root: string): boolean {
  const critical = (t: string) => isCriticalRemovalTarget(t, cwd, home, root);
  if (sub.program === 'rm' && hasRecursiveFlag(sub.argv)) return nonOptionArgs(sub.argv).some(critical);
  if (sub.program === 'find' && (sub.argv.includes('-delete') || sub.inner.some((c) => c.program === 'rm' && hasRecursiveFlag(c.argv)))) {
    // Only unfiltered finds (no -name/-path/-type/… tests) wipe the whole tree.
    const filtered = sub.argv.some((a) => /^-(i?name|i?path|i?wholename|i?regex|type|size|mtime|mmin|atime|amin|ctime|cmin|newer\w*|empty|user|group|perm|links|inum|samefile|uid|gid)$/.test(a));
    const roots = sub.argv.slice(1).filter((a, i, all) => !a.startsWith('-') && !['(', '!', ')'].includes(a) && all.slice(0, i).every((x) => !x.startsWith('-')));
    return !filtered && roots.some(critical);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const DEVICE_SINKS = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;

export function analyzeShell(command: string, opts: AnalyzeShellOptions = {}): ShellAnalysis {
  const home = opts.home ?? process.env.HOME ?? '/root';
  const baseCwd = opts.cwd ?? process.cwd();
  const acc: Acc = { errors: [], hasSubstitution: false, pipelineSeq: 0 };
  let subcommands: SimpleCommand[];
  try {
    subcommands = analyzeSource(command, [], acc, 0);
  } catch (e) {
    // e.g. stack exhaustion on adversarially nested quoting: never auto-allow what we cannot parse.
    acc.errors.push(`analysis failed: ${(e as Error).message}`);
    subcommands = [];
  }

  // Track literal `cd` so `cd build && rm -rf *` resolves against build/.
  let cwd: string | undefined = baseCwd;
  let critical = false;
  for (const sub of subcommands) {
    sub.cwd = cwd;
    if (sub.program === 'cd') {
      let ti = 1;
      while (/^-[LPe@]+$/.test(sub.argv[ti] ?? '')) ti++; // `cd -P /`: options are not the target
      if (sub.argv[ti] === '--') ti++;
      const target = sub.argv[ti];
      const t = (target ?? '~').replace(/^~(?=\/|$)/, home);
      // cd inside a subshell or nested command: later commands' directory is unknown (conservative).
      if (sub.subshell || sub.via.length > 0 || sub.words[ti]?.expansion || sub.words[ti]?.subs.length || t === '-') cwd = undefined;
      else if (t.startsWith('/')) cwd = path.normalize(t);
      else cwd = cwd === undefined ? undefined : path.resolve(cwd, t);
    } else if (sub.program === 'pushd' || sub.program === 'popd') cwd = undefined; // directory stack: not tracked
    if (criticalRemoval(sub, sub.cwd, home, baseCwd)) critical = true;
  }

  const unparseable = acc.errors.length > 0;
  const redirects = subcommands.flatMap((s) => s.redirects);
  const writeTargets = unique([...subcommands.flatMap(writeTargetsOf), ...(unparseable ? shellWriteTargets(command) : [])]).filter((t) => !DEVICE_SINKS.test(t));
  const readTargets = unique(subcommands.flatMap(readTargetsOf));
  const analysis: ShellAnalysis = {
    command,
    subcommands,
    programs: unique(subcommands.map((s) => s.program).filter(Boolean)),
    redirects,
    writeTargets,
    readTargets,
    unparseable,
    errors: acc.errors,
    hasSubstitution: acc.hasSubstitution,
    criticalPathRemoval: critical,
    tooLong: command.length > (opts.maxLength ?? 10_000),
    readOnly: false,
    labels: [],
    findings: [],
  };
  analysis.readOnly = !unparseable && subcommands.some((s) => s.argv.length > 0) && writeTargets.length === 0 && subcommands.every(isReadOnlyCommand);
  analysis.findings = classifyShell(analysis, { home, cwd: baseCwd });
  analysis.labels = SHELL_LABELS.filter((l) => analysis.findings.some((f) => f.label === l));
  return analysis;
}

const cache = new Map<string, ShellAnalysis>();

/** Memoized analyzeShell for hooks that inspect the same command several times. Treat the result as immutable. */
export function analyzeShellCached(command: string, opts: AnalyzeShellOptions = {}): ShellAnalysis {
  const key = `${opts.cwd ?? ''}\0${opts.home ?? ''}\0${opts.maxLength ?? ''}\0${command}`;
  let a = cache.get(key);
  if (!a) {
    a = analyzeShell(command, opts);
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(key, a);
  }
  return a;
}

export function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}
