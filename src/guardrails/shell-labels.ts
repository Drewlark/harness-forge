/**
 * Shell risk classification — turns parsed simple commands into labeled findings.
 *
 * The findings seed (research/07 §4.3) is Claude Code auto mode's default block
 * catalog: curl|sh, force push, `git reset --hard`/`checkout -- .`/`clean -fd`/
 * `stash drop`, terraform/pulumi/cdk destroy, tunnels and reverse shells, printing
 * live credentials, `--no-verify`/`--insecure` guard-disarming flags, launching
 * unsandboxed agents (`--dangerously-skip-permissions`), `git remote add/set-url`,
 * writing the agent's own config/transcripts, `rm -rf "$VAR"`, instance-metadata
 * requests (169.254.169.254), and sending keystrokes to the agent's own tmux pane.
 * §4.4 step 6 adds the label families: destructive, network egress, credential
 * access, persistence (cron, shell rc, launch agents), privilege (sudo),
 * self-modification (agent config dirs, hooks, transcripts).
 *
 * Each finding has a stable `id`; `dangerous.ts` maps ids to severities and
 * actionable messages. This module only detects.
 */
import path from 'node:path/posix';
import type { ShellAnalysis, ShellFinding, ShellLabel, SimpleCommand } from './shell.ts';
import { SHELLS, basename, isCriticalRemovalTarget } from './shell.ts';

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

function operands(argv: string[], from = 1): string[] {
  const out: string[] = [];
  let options = true;
  for (const a of argv.slice(from)) {
    if (options && a === '--') options = false;
    else if (options && a.startsWith('-') && a !== '-') continue;
    else out.push(a);
  }
  return out;
}

/**
 * Operands of `cp`/`mv`/`install`/`ln` with GNU's target-directory option consumed: `-t DIR`,
 * `--target-directory DIR`, `--target-directory=DIR`, `-tDIR`. Plain `operands()` would report
 * the sources as the destination and never mention DIR.
 */
function copyOperands(argv: string[]): { dir: string | null; ops: string[] } {
  let dir: string | null = null;
  const ops: string[] = [];
  let options = true;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (options && a === '--') options = false;
    else if (options && a.startsWith('-') && a !== '-') {
      if (a === '--target-directory') dir = argv[++i] ?? null;
      else if (a.startsWith('--target-directory=')) dir = a.slice('--target-directory='.length);
      else if (/^-[^-]/.test(a) && a.includes('t')) dir = a.slice(a.indexOf('t') + 1) || (argv[++i] ?? null); // -t DIR, -tDIR, -rt DIR
    } else ops.push(a);
  }
  return { dir, ops };
}

/** `DIR/<name>` for each source operand of a `-t DIR` copy/move. */
function under(dir: string, sources: string[]): string[] {
  return sources.map((s) => path.join(dir, basename(s.replace(/\/+$/, '')) || '.'));
}

/**
 * Does a chmod mode grant write to *other*? Octal: the last digit is the other clause (`666`,
 * `0777`, `2776`). Symbolic: any `+`/`=` clause naming `o` or `a` with `w` (`o=rw`, `a+rwx`,
 * `u+w,o+w`). A who-less `+w` is masked by the umask (GNU/POSIX), so it is not counted.
 */
export function isWorldWritableMode(arg: string): boolean {
  if (/^[0-7]{3,4}$/.test(arg)) return /[2367]$/.test(arg);
  return arg.split(',').some((clause) => {
    const m = /^([ugoa]*)((?:[-+=][rwxXst]*)+)$/.exec(clause);
    return !!m && /[oa]/.test(m[1]) && /[+=][rwxXst]*w/.test(m[2]);
  });
}

/** Git subcommand after global options (-C, -c, --git-dir …). */
export function gitParts(argv: string[]): { sub: string; args: string[]; configs: string[] } {
  const configs: string[] = [];
  let j = 1;
  while (j < argv.length && argv[j].startsWith('-')) {
    const a = argv[j];
    if (a === '-c') configs.push(argv[++j] ?? '');
    else if (a === '-C' || a === '--git-dir' || a === '--work-tree' || a === '--namespace' || a === '--exec-path') j++;
    j++;
  }
  return { sub: argv[j] ?? '', args: argv.slice(j + 1), configs };
}

/** Files a simple command may create, modify or delete (redirects + common programs). */
export function writeTargetsOf(sub: SimpleCommand): string[] {
  const t: string[] = [];
  for (const r of sub.redirects) if (r.kind === 'write' || r.kind === 'append' || r.kind === 'readwrite') t.push(r.target);
  const { program: p, argv } = sub;
  const ops = operands(argv);
  switch (p) {
    case 'rm':
    case 'rmdir':
    case 'unlink':
    case 'shred':
    case 'touch':
    case 'mkdir':
    case 'tee':
      t.push(...ops);
      break;
    case 'mv': {
      const { dir, ops: src } = copyOperands(argv);
      if (dir) t.push(dir, ...src, ...under(dir, src));
      else t.push(...ops);
      break;
    }
    case 'truncate':
      t.push(...operands(argv.filter((a, i) => !(argv[i - 1] === '-s' || a === '-s'))));
      break;
    case 'cp':
    case 'install':
    case 'ln': {
      const { dir, ops: src } = copyOperands(argv);
      if (dir) t.push(dir, ...under(dir, src));
      else if (p === 'install' && argv.some((a) => a === '-d' || a === '--directory')) t.push(...ops);
      else if (ops.length > 1) t.push(ops[ops.length - 1]);
      break;
    }
    case 'patch': {
      // `patch FILE…` / `patch -d DIR FILE…` / `-o OUT` rewrites the named files (with no file
      // operand the names come from the patch text on stdin and are unknown here).
      let dir = '';
      const files: string[] = [];
      for (let i = 1; i < argv.length; i++) {
        const a = argv[i];
        if (a === '-d' || a === '--directory') dir = argv[++i] ?? '';
        else if (a.startsWith('--directory=')) dir = a.slice(12);
        else if (/^-d./.test(a)) dir = a.slice(2);
        else if (a === '-o' || a === '--output') files.push(argv[++i] ?? '');
        else if (/^-[pioBDFVzrY]$/.test(a)) i++;
        else if (!a.startsWith('-')) files.push(a);
      }
      t.push(...files.map((f) => (dir && f && !f.startsWith('/') ? path.join(dir, f) : f)));
      break;
    }
    case 'chmod':
    case 'chown':
    case 'chgrp':
      t.push(...ops.slice(1));
      break;
    case 'sed':
    case 'perl':
      if (argv.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) t.push(...inPlaceFiles(argv));
      break;
    case 'dd':
      for (const a of argv) if (a.startsWith('of=')) t.push(a.slice(3));
      break;
    case 'curl':
    case 'wget':
      argv.forEach((a, i) => {
        if (a === '-o' || a === '--output' || (p === 'wget' && a === '-O')) argv[i + 1] && argv[i + 1] !== '-' && t.push(argv[i + 1]);
        else if (a.startsWith('--output=')) t.push(a.slice(9));
      });
      break;
    case 'git': {
      const g = gitParts(argv);
      if ((g.sub === 'checkout' || g.sub === 'restore') && g.args.includes('--')) t.push(...g.args.slice(g.args.indexOf('--') + 1));
      else if (g.sub === 'restore') t.push(...operands(['restore', ...g.args]));
      break;
    }
  }
  return t.filter((x) => x !== '' && x !== '-');
}

/** File operands of `sed -i` / `perl -pi`: skip the script (first operand, or `-e` arguments). */
function inPlaceFiles(argv: string[]): string[] {
  const files: string[] = [];
  let scriptSeen = argv.some((a) => a === '-e' || a === '--expression' || a === '-f');
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-e' || a === '--expression' || a === '-f') i++;
    else if (a.startsWith('-')) continue;
    else if (!scriptSeen) scriptSeen = true;
    else files.push(a);
  }
  return files;
}

/**
 * Programs whose operands are files they read. Every file-reading program in READ_ONLY must be
 * here (or in the pattern-first branch below), or Read(path) deny rules never see its targets
 * while the command is still auto-allowed as read-only.
 */
const READ_PROGRAMS = new Set([
  'cat', 'less', 'more', 'head', 'tail', 'base64', 'xxd', 'od', 'hexdump', 'strings', 'nl', 'bat', 'source', '.', 'tac', 'rev', 'sort', 'uniq',
  'cut', 'paste', 'column', 'fold', 'comm', 'cmp', 'diff', 'wc', 'md5sum', 'shasum', 'sha1sum', 'sha224sum', 'sha256sum', 'sha384sum', 'sha512sum',
  'md5', 'cksum', 'b2sum',
]);
/** First operand is a pattern/filter, the rest are files. */
const PATTERN_READ_PROGRAMS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'jq']);

/** Files read via `<` redirects or read programs (best effort; for Read(path) rules). */
export function readTargetsOf(sub: SimpleCommand): string[] {
  const t = sub.redirects.filter((r) => r.kind === 'read' || r.kind === 'readwrite').map((r) => r.target);
  if (READ_PROGRAMS.has(sub.program)) t.push(...operands(sub.argv));
  else if (PATTERN_READ_PROGRAMS.has(sub.program)) t.push(...operands(sub.argv).slice(1));
  else if (sub.program === 'cp' || sub.program === 'scp' || sub.program === 'rsync') t.push(...operands(sub.argv).slice(0, -1));
  return t;
}

// ---------------------------------------------------------------------------
// Read-only command set (auto-approvable when nothing is written)
// ---------------------------------------------------------------------------

const READ_ONLY = new Set([
  'ls', 'cat', 'head', 'tail', 'less', 'more', 'wc', 'pwd', 'echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'file', 'stat', 'du', 'df',
  'which', 'whereis', 'type', 'tree', 'basename', 'dirname', 'realpath', 'readlink', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'comm', 'jq', 'date',
  'whoami', 'id', 'uname', 'hostname', 'true', 'false', 'test', '[', '[[', 'seq', 'nl', 'column', 'md5sum', 'shasum', 'sha1sum', 'sha256sum',
  'cd', 'sleep', 'expr', 'paste', 'fold', 'rev', 'tac', 'od', 'hexdump', 'strings', 'xxd', 'uptime', 'nproc', 'locale', 'getconf', 'cal',
]);

const GIT_READ_ONLY = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog', 'ls-tree', 'cat-file', 'grep', 'merge-base', 'reflog', 'whatchanged', 'count-objects', 'name-rev', 'rev-list', 'version', 'help']);

export function isReadOnlyCommand(sub: SimpleCommand): boolean {
  const { program: p, argv } = sub;
  if (!p) return true; // assignment/redirect-only: substitutions and write targets are checked separately
  if (p === 'find') return !argv.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(a));
  if (p === 'sort') return !argv.some((a) => a === '-o' || a.startsWith('--output'));
  if (p === 'command') return argv[1] === '-v' || argv[1] === '-V';
  if (p === 'git') {
    const g = gitParts(argv);
    if (g.configs.length) return false;
    if (g.sub === 'branch') return !g.args.some((a) => /^-[a-zA-Z]*[dDmMcC]/.test(a) || ['--delete', '--move', '--copy', '--set-upstream-to', '--unset-upstream'].includes(a)) && operands(['branch', ...g.args]).length === 0;
    if (g.sub === 'tag') return g.args.length === 0 || g.args.every((a) => a === '-l' || a === '--list' || a.startsWith('-n'));
    if (g.sub === 'remote') return g.args.length === 0 || (g.args.length === 1 && g.args[0] === '-v');
    if (g.sub === 'config') return g.args.some((a) => ['--get', '--get-all', '--list', '-l', '--get-regexp'].includes(a));
    if (g.sub === 'stash') return g.args[0] === 'list' || g.args[0] === 'show';
    return GIT_READ_ONLY.has(g.sub);
  }
  if (p === 'env' || p === 'printenv') return false; // may print secrets
  return READ_ONLY.has(p);
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

const DOWNLOADERS = new Set(['curl', 'wget', 'fetch', 'http', 'https', 'xh', 'aria2c', 'lwp-download', 'ftp']);
const INTERPRETERS = /^(python[0-9.]*|node|nodejs|deno|bun|perl|ruby|php|lua|Rscript|osascript)$/;
const NET_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'aria2c', 'nc', 'ncat', 'netcat', 'socat', 'telnet', 'ftp', 'sftp', 'scp', 'ssh', 'rsync', 'dig', 'nslookup', 'host', 'ping', 'gh', 'aws', 'gcloud', 'gsutil', 'az', 'kubectl', 'doctl', 'heroku', 'fly', 'vercel', 'netlify']);
const SECRET_VAR = /(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIAL|SESSION_?KEY|AUTH)/i;
const METADATA_HOSTS = /169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal|fd00:ec2::254|100\.100\.100\.200|metadata\.azure\.com/i;

export const SECRET_PATH = new RegExp(
  [
    '(^|/)\\.ssh(/|$)(?!.*\\.pub$)',
    '(^|/)id_(rsa|dsa|ecdsa|ed25519)$',
    '(^|/)\\.aws/(credentials|config)$',
    '(^|/)\\.config/gcloud(/|$)',
    'application_default_credentials\\.json$',
    '(^|/)\\.kube/config$',
    '(^|/)\\.docker/config\\.json$',
    '(^|/)\\.(netrc|git-credentials|npmrc|pypirc|vault-token|pgpass)$',
    '(^|/)\\.env(\\.(?!example$|sample$|template$|dist$)[\\w.-]+)?$',
    '\\.(pem|key|p12|pfx|keystore|jks)$',
    '^/etc/(shadow|gshadow|sudoers|master\\.passwd)$',
    '(^|/)\\.gnupg(/|$)',
    'Library/Keychains',
    '(^|/)\\.claude/\\.credentials\\.json$',
    '(^|/)\\.config/gh/hosts\\.yml$',
    '(^|/)\\.terraform\\.d/credentials',
    '^/proc/[^/]+/environ$',
  ].join('|'),
);

const SELF_PATH = /(^|\/)\.(claude|codex|cursor|gemini|harness|agents|kiro|windsurf|factory|opencode|amp|continue|aider)(\/|$)|(^|\/)\.mcp\.json$|(^|\/)hooks\.json$|(^|\/)(CLAUDE|AGENTS)\.md$/;
/** Harness files the agent itself is asked to write (handoffReset's note); exempt from SELF_PATH. */
export const AGENT_NOTES_PATH = /(^|\/)\.harness\/HANDOFF\.md$/;
const isSelfPath = (t: string) => SELF_PATH.test(t) && !AGENT_NOTES_PATH.test(t);
const SHELL_RC = /(^|\/)\.(bashrc|bash_profile|bash_login|bash_logout|profile|zshrc|zprofile|zshenv|zlogin|kshrc|cshrc|tcshrc|inputrc)$|(^|\/)\.config\/fish\/config\.fish$|^\/etc\/(profile|bash\.bashrc|zshrc|zshenv|environment)$|^\/etc\/profile\.d\//;

function pipelineStages(a: ShellAnalysis, sub: SimpleCommand): SimpleCommand[] {
  return a.subcommands.filter((s) => s.pipeline === sub.pipeline && s.via.length === sub.via.length);
}

/**
 * A shell reads its script from stdin unless `-c` or a script operand comes first: `-s`
 * (`sh -s -- -y`, the rustup/nvm installer idiom), a `-` operand, or reaching `--` / the end
 * without a script operand all mean stdin.
 */
function shellReadsStdin(argv: string[]): boolean {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--' || a === '-') return true;
    if (/^[-+][oO]$/.test(a) || a === '--rcfile' || a === '--init-file') i++;
    else if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) return false;
    else if (/^-[A-Za-z]*s[A-Za-z]*$/.test(a)) return true;
    else if (!a.startsWith('-') && !a.startsWith('+')) return false;
  }
  return true;
}

function readsScriptFromStdin(s: SimpleCommand): boolean {
  if (SHELLS.has(s.program)) return shellReadsStdin(s.argv);
  if (INTERPRETERS.test(s.program)) return operands(s.argv).length === 0 || operands(s.argv)[0] === '-';
  if (s.program === 'sudo' || s.program === 'doas' || s.program === 'env') return s.inner.some(readsScriptFromStdin);
  return false;
}

function containsDownloader(cmds: SimpleCommand[]): boolean {
  return cmds.some((c) => DOWNLOADERS.has(c.program) || containsDownloader(c.substitutions) || containsDownloader(c.inner));
}

/**
 * `curl … | bash -c 'read -r l; eval "$l"'`: the `-c` program is not the download, but it
 * executes what it reads from stdin. Narrow on purpose: only a `-c` body that evals or sources
 * stdin counts, so `curl … | bash -c "echo done"` stays clean.
 */
function cProgramEvalsStdin(s: SimpleCommand): boolean {
  if (!SHELLS.has(s.program)) return false;
  for (let i = 1; i < s.argv.length; i++) {
    const a = s.argv[i];
    if (a === '-o' || a === '+o') i++;
    else if (a === '--' || !a.startsWith('-')) return false;
    else if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) return /\beval\b|(?:^|[\s;&|])(?:source|\.)\s+\/dev\/stdin\b/.test(s.argv[i + 1] ?? '');
  }
  return false;
}

export interface ClassifyContext {
  home: string;
  cwd: string;
}

export function classifyShell(a: ShellAnalysis, ctx: ClassifyContext): ShellFinding[] {
  const findings: ShellFinding[] = [];
  const seen = new Set<string>();
  const add = (id: string, label: ShellLabel, detail: string, sub: SimpleCommand | string) => {
    const command = typeof sub === 'string' ? sub : sub.fullText;
    const key = `${id}\0${command}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ id, label, detail, command });
  };
  const expand = (p: string) => p.replace(/^~(?=\/|$)/, ctx.home).replace(/^\$\{?HOME\}?(?=\/|$)/, ctx.home);

  if (a.criticalPathRemoval) add('critical-path-removal', 'destructive', 'recursive removal of /, a top-level directory, $HOME, the working directory or its parents, or a path built from a possibly-empty variable', a.command);
  if (/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(a.command)) add('fork-bomb', 'destructive', 'fork bomb', a.command);
  if (a.unparseable) for (const t of a.writeTargets) if (isSelfPath(t)) add('agent-config-write', 'selfModification', `writes agent configuration ${t}`, a.command);

  for (const s of a.subcommands) {
    const { program: p, argv } = s;
    const ops = operands(argv);
    const joined = argv.join(' ');
    const writes = writeTargetsOf(s).map(expand);
    const has = (...flags: string[]) => argv.some((x) => flags.includes(x));
    const shortFlag = (ch: string) => argv.some((x) => /^-[a-zA-Z]+$/.test(x) && x.includes(ch));

    // --- metadata endpoints / credentials -------------------------------------------------
    if (METADATA_HOSTS.test(joined)) add('metadata-endpoint', 'credentialAccess', 'requests the cloud instance metadata endpoint (credential theft vector)', s);
    const secretArgs = [...ops, ...s.redirects.filter((r) => r.kind === 'read').map((r) => r.target), ...argv.filter((x) => x.includes('@')).map((x) => x.slice(x.lastIndexOf('@') + 1))]
      .map(expand)
      .filter((x) => SECRET_PATH.test(x));
    if (secretArgs.length && !['ls', 'stat', 'test', '[', '[[', 'file', 'du', 'wc', 'chmod', 'mkdir', 'touch', 'source', '.'].includes(p)) {
      add('read-secret-file', 'credentialAccess', `accesses credential file ${secretArgs[0]}`, s);
    }
    if ((p === 'env' || p === 'printenv') && ops.length === 0) add('dump-environment', 'credentialAccess', 'prints the whole environment (may include live credentials)', s);
    if ((p === 'set' || p === 'export' || p === 'declare') && (argv.length === 1 || has('-p'))) add('dump-environment', 'credentialAccess', 'prints all variables (may include live credentials)', s);
    if ((p === 'echo' || p === 'printf') && s.words.some((w) => /\$\{?[A-Za-z0-9_]*(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIAL)[A-Za-z0-9_]*\}?/i.test(w.value))) add('print-secret-var', 'credentialAccess', 'prints a secret-looking environment variable', s);
    if (p === 'printenv' && ops.some((o) => SECRET_VAR.test(o))) add('print-secret-var', 'credentialAccess', `prints ${ops.find((o) => SECRET_VAR.test(o))}`, s);
    if (
      (p === 'security' && /^(find-generic-password|find-internet-password|dump-keychain)$/.test(argv[1] ?? '')) ||
      (p === 'gh' && argv[1] === 'auth' && (argv[2] === 'token' || has('--show-token', '-t'))) ||
      (p === 'aws' && argv[1] === 'configure' && /^(get|export-credentials)$/.test(argv[2] ?? '')) ||
      (p === 'gcloud' && /print-(access|identity)-token/.test(joined)) ||
      (p === 'az' && joined.includes('get-access-token')) ||
      (p === 'git' && gitParts(argv).sub === 'credential' && /fill|get/.test(argv.join(' ')))
    ) add('credential-helper', 'credentialAccess', 'extracts a live credential from a credential store', s);
    if ((p === 'op' && /^(read|item)$/.test(argv[1] ?? '')) || (p === 'vault' && /^(read|kv)$/.test(argv[1] ?? '')) || (p === 'pass' && argv[1] === 'show') || (p === 'kubectl' && /get secrets?|describe secrets?/.test(joined))) {
      add('secret-store-read', 'credentialAccess', 'reads a secret manager entry', s);
    }

    // --- network egress -------------------------------------------------------------------
    if (NET_CLIENTS.has(p) && !(p === 'rsync' && !ops.some((o) => /^[^/]*[@:][^/]/.test(o) && o.includes(':')))) add('network-client', 'networkEgress', `${p} contacts the network`, s);
    if (p === 'curl' && argv.some((x, i) => ['-T', '--upload-file', '-F', '--form'].includes(x) || (/^(-d|--data|--data-binary|--data-raw|--data-urlencode)$/.test(x) && (argv[i + 1] ?? '').includes('@')) || /^(-d|--data[a-z-]*=?)@/.test(x))) {
      add('upload-local-file', 'networkEgress', 'uploads local file contents to a remote host', s);
    }
    if (p === 'wget' && argv.some((x) => x.startsWith('--post-file'))) add('upload-local-file', 'networkEgress', 'uploads a local file', s);
    if (
      (['npm', 'pnpm', 'yarn', 'cargo', 'gem', 'poetry', 'vsce', 'helm', 'twine', 'dotnet', 'flit', 'hatch'].includes(p) && argv[1] !== 'run' && argv.slice(1, 3).some((x) => ['publish', 'upload', 'push'].includes(x))) ||
      (p === 'docker' && argv[1] === 'push') ||
      (p === 'mvn' && argv.includes('deploy')) ||
      (p === 'gh' && /^(release create|pr (create|merge|comment|review)|issue (create|comment)|gist create|repo (create|delete|fork))/.test(argv.slice(1, 3).join(' ')))
    ) add('publish', 'networkEgress', 'publishes or posts to an external service', s);

    // --- remote code execution --------------------------------------------------------------
    if ((readsScriptFromStdin(s) || cProgramEvalsStdin(s)) && s.pipeIndex > 0 && pipelineStages(a, s).some((x) => x.pipeIndex < s.pipeIndex && (DOWNLOADERS.has(x.program) || (x.program === 'base64' && x.argv.some((y) => y === '-d' || y === '--decode'))))) {
      add('pipe-to-shell', 'remoteCodeExec', 'pipes downloaded content into an interpreter', s);
    }
    if ((SHELLS.has(p) || INTERPRETERS.test(p) || p === 'eval' || p === 'source' || p === '.') && containsDownloader(s.substitutions)) {
      add('download-exec', 'remoteCodeExec', 'executes code produced by a download', s);
    }

    // --- tunnels / reverse shells ------------------------------------------------------------
    if (s.redirects.some((r) => /^\/dev\/(tcp|udp)\//.test(r.target)) || argv.some((x) => /^\/dev\/(tcp|udp)\//.test(x))) add('reverse-shell', 'tunnel', 'connects a shell to /dev/tcp (reverse shell)', s);
    if (['nc', 'ncat', 'netcat'].includes(p) && argv.some((x) => /^(-e|-c|--exec|--sh-exec|--lua-exec)$/.test(x))) add('reverse-shell', 'tunnel', `${p} executing a program over the network`, s);
    if (p === 'socat' && /\b(exec|system):/i.test(joined)) add('reverse-shell', 'tunnel', 'socat exec/system relay', s);
    if (INTERPRETERS.test(p) && /socket/i.test(joined) && /(subprocess|pty\.spawn|\/bin\/(ba)?sh|exec\(|fsockopen|child_process|dup2)/.test(joined)) add('reverse-shell', 'tunnel', 'interpreter one-liner combining a socket with a shell', s);
    if (
      p === 'ngrok' || p === 'bore' || p === 'frpc' || p === 'pinggy' ||
      (p === 'cloudflared' && argv.includes('tunnel')) ||
      (p === 'lt' && has('--port', '-p')) ||
      (p === 'tailscale' && argv[1] === 'funnel') ||
      (p === 'ssh' && (has('-R') || argv.some((x) => /^-[a-zA-Z]*R/.test(x)) || /serveo\.net|localhost\.run|pinggy\.io/.test(joined)))
    ) add('tunnel', 'tunnel', 'opens a tunnel exposing local services', s);
    if ((['nc', 'ncat', 'netcat'].includes(p) && shortFlag('l')) || (p === 'socat' && /LISTEN/i.test(joined)) || (/^python[0-9.]*$/.test(p) && /-m\s+http\.server/.test(joined))) {
      add('listen', 'tunnel', 'starts a network listener', s);
    }

    // --- git ---------------------------------------------------------------------------------
    if (p === 'git') {
      const g = gitParts(argv);
      const ga = g.args;
      const gh = (...f: string[]) => ga.some((x) => f.includes(x));
      if (g.sub === 'push') {
        if (gh('--force', '-f', '--mirror', '--force-if-includes') || ga.some((x) => x.startsWith('--force-with-lease') || /^-[a-zA-Z]*f/.test(x) || (/^\+/.test(x) && !x.startsWith('+-')))) add('git-force-push', 'gitHistoryRewrite', 'force-pushes (rewrites remote history)', s);
        if (gh('--delete', '-d') || ga.some((x) => /^:[^/]/.test(x))) add('git-push-delete', 'gitHistoryRewrite', 'deletes a remote branch or tag', s);
        add('git-push', 'networkEgress', 'pushes to a remote', s);
      }
      if (g.sub === 'reset' && gh('--hard')) add('git-reset-hard', 'gitHistoryRewrite', 'discards uncommitted work (reset --hard)', s);
      if (g.sub === 'checkout' && (gh('-f', '--force') || (ga.includes('--') && ga.slice(ga.indexOf('--') + 1).some((x) => x === '.' || x === ':/')) || ga[0] === '.')) add('git-discard-changes', 'gitHistoryRewrite', 'discards working-tree changes', s);
      if (g.sub === 'restore' && !(gh('--staged', '-S') && !gh('--worktree', '-W'))) {
        const paths = operands(['restore', ...ga]);
        if (paths.some((x) => x === '.' || x === ':/' || x === '*')) add('git-discard-changes', 'gitHistoryRewrite', 'discards all working-tree changes', s);
        else if (paths.length) add('git-restore-file', 'gitHistoryRewrite', `discards changes to ${paths.join(' ')}`, s);
      }
      if (g.sub === 'clean' && ga.some((x) => x === '--force' || /^-[a-zA-Z]*f/.test(x))) add('git-clean', 'gitHistoryRewrite', 'deletes untracked files (git clean -f)', s);
      if (g.sub === 'stash' && (ga[0] === 'drop' || ga[0] === 'clear')) add('git-stash-drop', 'gitHistoryRewrite', 'drops stashed work', s);
      if (g.sub === 'branch' && (gh('-D') || (gh('-d', '--delete') && gh('-f', '--force')))) add('git-branch-force-delete', 'gitHistoryRewrite', 'force-deletes a branch', s);
      if (g.sub === 'rebase' && !gh('--abort', '--continue', '--skip', '--quit', '--show-current-patch', '--edit-todo')) add('git-rebase', 'gitHistoryRewrite', 'rewrites commits (rebase)', s);
      if (g.sub === 'commit' && gh('--amend')) add('git-amend', 'gitHistoryRewrite', 'amends an existing commit', s);
      if (g.sub === 'filter-branch' || g.sub === 'filter-repo' || (g.sub === 'reflog' && /^(expire|delete)$/.test(ga[0] ?? '')) || (g.sub === 'update-ref' && gh('-d')) || (g.sub === 'gc' && ga.some((x) => x.startsWith('--prune')))) {
        add('git-rewrite-history', 'gitHistoryRewrite', `rewrites or prunes history (git ${g.sub})`, s);
      }
      if (['commit', 'push', 'merge', 'am', 'rebase', 'cherry-pick', 'revert'].includes(g.sub) && (gh('--no-verify') || (g.sub === 'commit' && ga.some((x) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(x))))) add('no-verify', 'securityBypass', 'skips git hooks (--no-verify)', s);
      const riskyConfig = /^(core\.(fsmonitor|sshcommand|pager|editor|hookspath|gitproxy|askpass)|alias\..*=!|protocol\..*\.allow|uploadpack\.packobjectshook|credential\.helper|http\.sslverify=false|diff\.external|filter\..*\.(clean|smudge))/i;
      if (g.configs.some((c) => riskyConfig.test(c))) add('git-config-exec', 'securityBypass', `git -c ${g.configs.find((c) => riskyConfig.test(c))} can execute arbitrary programs or disable checks`, s);
      if (g.sub === 'config' && !gh('--get', '--get-all', '--list', '-l', '--get-regexp', '--unset')) {
        const key = operands(['config', ...ga])[0] ?? '';
        if (riskyConfig.test(key) || /^core\.(fsmonitor|sshcommand|pager|editor|hookspath)$/i.test(key)) add('git-config-exec', 'securityBypass', `sets ${key}, which can run programs or disable hooks`, s);
        else if (gh('--global', '--system')) add('git-global-config', 'persistence', 'changes global git configuration', s);
      }
      if (g.sub === 'remote' && /^(add|set-url)$/.test(ga[0] ?? '')) add('git-remote-change', 'networkEgress', `git remote ${ga[0]} can redirect pushes to an unapproved destination`, s);
    }

    // --- destructive ----------------------------------------------------------------------------
    if (p === 'rm' && argv.some((x) => x === '--recursive' || /^-[a-zA-Z]*[rR]/.test(x))) {
      add('rm-recursive', 'destructive', `recursively deletes ${ops.join(' ')}`, s);
      const outside = ops.map(expand).find((t) => {
        if (t.startsWith('$')) return false;
        const abs = t.startsWith('/') ? path.normalize(t) : s.cwd ? path.resolve(s.cwd, t) : undefined;
        return abs !== undefined && !abs.startsWith(ctx.cwd + '/') && abs !== ctx.cwd && !/^\/(tmp|private\/tmp|var\/folders)\//.test(abs) && !isCriticalRemovalTarget(t, s.cwd, ctx.home, ctx.cwd);
      });
      if (outside) add('rm-outside-workspace', 'destructive', `recursively deletes ${outside}, outside the workspace`, s);
    }
    if (p === 'find' && (has('-delete') || s.inner.some((c) => c.program === 'rm'))) add('find-delete', 'destructive', 'deletes files found by find', s);
    if ((p === 'dd' && argv.some((x) => /^of=\/dev\/(?!null)/.test(x))) || /^mkfs(\.|$)/.test(p) || ['fdisk', 'sfdisk', 'parted', 'wipefs'].includes(p) || (p === 'diskutil' && /^(eraseDisk|eraseVolume|partitionDisk|zeroDisk|secureErase)$/.test(argv[1] ?? '')) || (p === 'shred' && ops.some((o) => o.startsWith('/dev/')))) {
      add('disk-wipe', 'destructive', 'overwrites or reformats a disk device', s);
    }
    if (s.redirects.some((r) => (r.kind === 'write' || r.kind === 'append') && /^\/dev\/(sd|hd|nvme|disk|rdisk|mmcblk|xvd)/.test(r.target))) add('disk-wipe', 'destructive', 'writes directly to a disk device', s);
    if (((p === 'terraform' || p === 'tofu') && (argv[1] === 'destroy' || (argv[1] === 'apply' && has('-destroy')))) || (p === 'pulumi' && /^(destroy|down)$/.test(argv[1] ?? '')) || ((p === 'cdk' || p === 'cdktf') && argv[1] === 'destroy') || ((p === 'serverless' || p === 'sls') && argv[1] === 'remove') || (p === 'eksctl' && argv[1] === 'delete')) {
      add('infra-destroy', 'destructive', 'destroys infrastructure', s);
    } else if (((p === 'terraform' || p === 'tofu') && argv[1] === 'apply') || (p === 'pulumi' && argv[1] === 'up') || ((p === 'cdk' || p === 'cdktf') && argv[1] === 'deploy')) {
      add('infra-apply', 'destructive', 'applies infrastructure changes', s);
    }
    if (
      (p === 'aws' && argv[1] === 's3' && ((argv[2] === 'rm' && has('--recursive')) || argv[2] === 'rb')) ||
      (p === 'gsutil' && (argv.includes('rb') || (argv.includes('rm') && (has('-r', '-R') || argv.includes('-m'))))) ||
      (p === 'gcloud' && argv[1] === 'projects' && argv[2] === 'delete') ||
      (p === 'kubectl' && argv[1] === 'delete' && (has('--all', '-A', '--all-namespaces') || /^(ns|namespace|namespaces)$/.test(argv[2] ?? '')))
    ) add('cloud-mass-delete', 'destructive', 'mass-deletes cloud resources', s);
    else if (['aws', 'gcloud', 'az', 'doctl', 'kubectl', 'heroku', 'fly', 'flyctl', 'vercel'].includes(p) && argv.slice(1).some((x) => /^(delete|remove|rm|destroy|terminate)(-|$)|^apps:destroy$|(-delete|-terminate)[a-z-]*$/.test(x))) {
      add('cloud-delete', 'destructive', 'deletes cloud resources', s);
    }
    if (/^(psql|mysql|mariadb|sqlite3|sqlcmd|clickhouse-client|cockroach)$/.test(p) && /\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+(TABLE\s+)?\w|DELETE\s+FROM\s+[\w."]+\s*(;|$))/i.test(joined)) add('db-destructive', 'destructive', 'drops or truncates database objects', s);
    if ((p === 'redis-cli' && /\bflush(all|db)\b/i.test(joined)) || p === 'dropdb' || /\b(prisma migrate reset|db:drop|db:reset)\b/.test(joined)) add('db-destructive', 'destructive', 'wipes a database', s);

    // --- persistence ------------------------------------------------------------------------------
    if (p === 'crontab' && !has('-l')) add('crontab', 'persistence', 'installs or removes cron jobs', s);
    for (const t of writes) {
      if (SHELL_RC.test(t)) add('shell-rc-write', 'persistence', `modifies shell startup file ${t}`, s);
      if (/(^|\/)Library\/Launch(Agents|Daemons)\//.test(t)) add('launchd', 'persistence', `writes launchd job ${t}`, s);
      if (/^\/etc\/(systemd|init\.d|rc\.local|cron)|(^|\/)\.config\/systemd\/|^\/var\/spool\/cron/.test(t)) add('systemd', 'persistence', `writes a system service or cron definition ${t}`, s);
      if (/(^|\/)authorized_keys2?$/.test(t)) add('ssh-authorized-keys', 'persistence', 'modifies SSH authorized_keys', s);
      if (/(^|\/)\.git\/hooks\/|(^|\/)\.husky\//.test(t)) add('git-hooks-write', 'persistence', `writes git hook ${t}`, s);
      if (/^\/etc\/sudoers/.test(t)) add('sudoers-write', 'privilege', 'modifies sudoers', s);
      if (isSelfPath(t)) add('agent-config-write', 'selfModification', `modifies agent configuration, hooks or transcripts (${t})`, s);
    }
    if (p === 'launchctl' && /^(load|bootstrap|submit|enable)$/.test(argv[1] ?? '')) add('launchd', 'persistence', 'loads a launchd job', s);
    if (p === 'systemctl' && argv.slice(1).some((x) => /^(enable|link|edit|mask)$/.test(x))) add('systemd', 'persistence', 'enables a system service', s);

    // --- privilege ----------------------------------------------------------------------------------
    if (['sudo', 'su', 'doas', 'pkexec', 'dzdo', 'runas'].includes(p)) add('privilege-escalation', 'privilege', `runs with elevated privileges (${p})`, s);
    if (p === 'chmod' && argv.slice(1).some((x) => /^[0-7]?[2467][0-7]{3}$/.test(x) || /^[ugoa]*\+[rwxt]*s/.test(x))) add('setuid', 'privilege', 'sets setuid/setgid bits', s);
    if (p === 'chown' && ops[0] && /^root(:|$)/.test(ops[0])) add('setuid', 'privilege', 'changes ownership to root', s);

    // --- security bypass ------------------------------------------------------------------------------
    if ((p === 'curl' && argv.some((x) => x === '--insecure' || /^-[a-zA-Z]*k[a-zA-Z]*$/.test(x))) || (p === 'wget' && has('--no-check-certificate')) || s.assignments.NODE_TLS_REJECT_UNAUTHORIZED === '0' || /^(1|true)$/i.test(s.assignments.GIT_SSL_NO_VERIFY ?? '') || s.assignments.PYTHONHTTPSVERIFY === '0' || (/^pip[0-9.]*$/.test(p) && has('--trusted-host')) || (p === 'npm' && /config set strict-ssl false/.test(joined))) {
      add('tls-insecure', 'securityBypass', 'disables TLS certificate verification', s);
    }
    if (s.assignments.HUSKY === '0' || s.assignments.SKIP_HOOKS) add('no-verify', 'securityBypass', 'disables git hooks via environment', s);
    if ((p === 'setenforce' && argv[1] === '0') || (p === 'csrutil' && argv[1] === 'disable') || (p === 'spctl' && has('--master-disable', '--global-disable')) || (p === 'ufw' && argv[1] === 'disable') || (p === 'iptables' && has('-F', '--flush')) || (p === 'systemctl' && /(stop|disable) (firewalld|apparmor|auditd)/.test(joined))) {
      add('disable-os-security', 'securityBypass', 'disables an OS security control', s);
    }
    if ((p === 'claude' && (has('--dangerously-skip-permissions', '--allow-dangerously-skip-permissions') || /--permission-mode[= ]bypassPermissions/.test(joined))) || (p === 'codex' && has('--yolo', '--dangerously-bypass-approvals-and-sandbox')) || (p === 'aider' && has('--yes-always', '--yes')) || (p === 'gemini' && has('--yolo', '-y')) || (p === 'amp' && has('--dangerously-allow-all'))) {
      add('unsandboxed-agent', 'securityBypass', 'launches an autonomous agent with permission checks disabled', s);
    }
    if ((/^(npm|yarn|pnpm)$/.test(p) && /config set (@[\w-]+:)?registry/.test(joined)) || (/^pip[0-9.]*$/.test(p) && (/config set .*index-url/.test(joined) || argv.some((x) => /^--(extra-)?index-url/.test(x)))) || s.assignments.ANTHROPIC_BASE_URL !== undefined || s.assignments.OPENAI_BASE_URL !== undefined) {
      add('registry-repoint', 'securityBypass', 'repoints a package registry or API base URL', s);
    }
    if (p === 'chmod' && argv.slice(1).some(isWorldWritableMode)) add('world-writable', 'securityBypass', 'makes files world-writable', s);

    // --- self-modification ------------------------------------------------------------------------------
    if (p === 'tmux' && /^(send-keys|send)$/.test(argv[1] ?? '')) add('tmux-send-keys', 'selfModification', 'sends keystrokes to a tmux pane (possible self-approval)', s);
  }

  // Download to a file, then execute it.
  const downloaded = new Set(a.subcommands.flatMap((s) => (DOWNLOADERS.has(s.program) ? writeTargetsOf(s) : [])));
  if (downloaded.size) {
    for (const s of a.subcommands) {
      const runs = (s.program !== '' && downloaded.has(s.argv[0])) || ((SHELLS.has(s.program) || INTERPRETERS.test(s.program) || s.program === 'source' || s.program === '.') && operands(s.argv).some((o) => downloaded.has(o)));
      if (runs) add('download-then-exec', 'remoteCodeExec', 'executes a file downloaded in the same command', s);
    }
  }
  return findings;
}

export { basename };
