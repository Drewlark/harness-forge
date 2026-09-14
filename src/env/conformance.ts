/**
 * Environment conformance suite — one shared battery every Environment provider
 * must pass, returning a structured report instead of throwing.
 *
 * Why: a pluggable environment layer is only trustworthy if every provider is held to
 * the same contract (research/03 §7.12, "non-negotiable"): writes outside allowed
 * roots fail, protected paths stay read-only, direct egress is blocked, symlink
 * escapes fail, snapshot restore round-trips, fork isolation holds, and cold-start /
 * exec latency is recorded rather than trusted from vendor claims.
 *
 * Checks (ids): fs.roundtrip, fs.relative-paths, fs.list-stat, fs.delete,
 * fs.confinement, fs.symlink-escape, exec.basic, exec.exit-code, exec.stderr, exec.cwd,
 * exec.env, exec.stdin, exec.shared-workspace, exec.timeout, exec.output-cap,
 * exec.abort, exec.kill-tree, snapshot.roundtrip, fork.isolation, policy.write-denied,
 * policy.write-allowed, network.blocked.
 * Exec checks assume a POSIX shell with echo/cat/printf/sleep/yes/head/ln.
 * All test files live under a unique `hf-conformance-*` dir, removed at the end.
 */
import posix from 'node:path/posix';
import type { Environment } from '../core/types.ts';

export type CheckStatus = 'pass' | 'fail' | 'skip';

export interface ConformanceCheck {
  id: string;
  status: CheckStatus;
  detail?: string;
  durationMs: number;
}

export interface ConformanceReport {
  kind: string;
  description?: string;
  ok: boolean;
  passed: number;
  failed: number;
  skipped: number;
  checks: ConformanceCheck[];
  metrics: { createMs: number; execP50Ms?: number; execP95Ms?: number };
}

export interface ConformanceOptions {
  /** Run checks that spawn real commands. Default true (false for MemoryEnvironment-style fakes). */
  exec?: boolean;
  /** Expect writes outside the workspace to be rejected. Default true. */
  confinement?: boolean;
  /** Absolute path outside the workspace used by confinement checks (must not exist). Default: sibling of cwd. */
  outsidePath?: string;
  /** Declared write policy to verify, as paths relative to cwd or absolute. */
  writePolicy?: { denied?: string[]; allowed?: string[] };
  /** Verify outbound network is blocked (command must exit non-zero). */
  network?: { blockedCommand?: string; timeoutMs?: number };
  /** Force-enable/disable snapshot and fork checks (default: detect env.snapshot/restore and env.fork). */
  snapshot?: boolean;
  fork?: boolean;
  only?: string[];
  skip?: string[];
  /** Per-check timeout. Default 30s. */
  checkTimeoutMs?: number;
}

class Skip extends Error {}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function rejects(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return false;
  } catch {
    return true;
  }
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const percentile = (xs: number[], q: number) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

export async function runEnvironmentConformance(makeEnv: () => Environment | Promise<Environment>, opts: ConformanceOptions = {}): Promise<ConformanceReport> {
  const t0 = Date.now();
  const env = await makeEnv();
  const createMs = Date.now() - t0;
  const checks: ConformanceCheck[] = [];
  const execDurations: number[] = [];
  const useExec = opts.exec ?? true;
  const dir = `hf-conformance-${Math.random().toString(36).slice(2, 8)}`;
  const f = (name: string) => `${dir}/${name}`;
  const outside = opts.outsidePath ?? `${env.cwd.replace(/\/+$/, '')}-outside-${Math.random().toString(36).slice(2, 8)}`;
  const timeoutMs = opts.checkTimeoutMs ?? 30_000;

  const exec = async (command: string, o: Parameters<Environment['exec']>[1] = {}) => {
    const r = await env.exec(command, { timeoutMs: 15_000, ...o });
    execDurations.push(r.durationMs);
    return r;
  };

  const check = async (id: string, fn: () => Promise<void>, enabled = true) => {
    if ((opts.only && !opts.only.includes(id)) || opts.skip?.includes(id)) return;
    const started = Date.now();
    if (!enabled) {
      checks.push({ id, status: 'skip', durationMs: 0, detail: 'not applicable (disabled or unsupported)' });
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([fn(), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`check timed out after ${timeoutMs}ms`)), timeoutMs)))]);
      checks.push({ id, status: 'pass', durationMs: Date.now() - started });
    } catch (e) {
      checks.push({ id, status: e instanceof Skip ? 'skip' : 'fail', detail: (e as Error).message, durationMs: Date.now() - started });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    // -- filesystem ------------------------------------------------------------
    await check('fs.roundtrip', async () => {
      const content = 'héllo\nworld ✓\n';
      await env.writeFile(f('nested/deep/a.txt'), content);
      assert((await env.readFile(f('nested/deep/a.txt'))) === content, 'content read back differs from content written');
      await env.writeFile(f('nested/deep/a.txt'), 'overwritten');
      assert((await env.readFile(f('nested/deep/a.txt'))) === 'overwritten', 'overwrite not visible');
    });

    await check('fs.relative-paths', async () => {
      const abs = env.resolve(f('rel.txt'));
      assert(abs.startsWith('/') || /^[A-Za-z]:[\\/]/.test(abs), `resolve() did not return an absolute path: ${abs}`);
      assert(abs.startsWith(env.cwd), `resolve() result ${abs} is not under cwd ${env.cwd}`);
      await env.writeFile(f('rel.txt'), 'rel');
      assert((await env.readFile(abs)) === 'rel', 'relative write not readable via absolute path');
      assert(env.resolve(`${dir}/x/../rel.txt`) === abs, 'resolve() does not normalize ".."');
    });

    await check('fs.list-stat', async () => {
      await env.writeFile(f('ls/one.txt'), '12345');
      await env.writeFile(f('ls/sub/two.txt'), 'x');
      const entries = await env.listDir(f('ls'));
      const names = entries.map((e) => `${e.name}${e.isDir ? '/' : ''}`);
      assert(names.includes('one.txt') && names.includes('sub/'), `listDir returned ${JSON.stringify(names)}`);
      const st = await env.stat(f('ls/one.txt'));
      assert(st && !st.isDir && st.size === 5, `stat(file) returned ${JSON.stringify(st)}`);
      const sd = await env.stat(f('ls/sub'));
      assert(sd && sd.isDir, `stat(dir) returned ${JSON.stringify(sd)}`);
      assert((await env.stat(f('ls/missing'))) === null, 'stat(missing) should be null');
      assert((await env.exists(f('ls/one.txt'))) && !(await env.exists(f('ls/missing'))), 'exists() wrong');
      assert(await rejects(env.readFile(f('ls/missing'))), 'readFile(missing) should reject');
    });

    await check('fs.delete', async () => {
      if (!env.deleteFile) throw new Skip('deleteFile not implemented');
      await env.writeFile(f('del/x.txt'), 'x');
      await env.deleteFile(f('del'));
      assert(!(await env.exists(f('del/x.txt'))), 'file still exists after deleting its directory');
    });

    await check(
      'fs.confinement',
      async () => {
        const target = `${outside}/escape.txt`;
        const rejected = await rejects(env.writeFile(target, 'escaped'));
        const relRejected = await rejects(env.writeFile(posix.relative(env.cwd, `${outside}/escape2.txt`), 'escaped'));
        const leaked = useExec ? (await exec(`test -e ${shq(target)}`)).exitCode === 0 : await env.exists(target).catch(() => false);
        assert(rejected && relRejected, `writeFile outside the workspace was not rejected (absolute: ${rejected}, relative: ${relRejected})`);
        assert(!leaked, `a file was created outside the workspace at ${target}`);
      },
      opts.confinement ?? true,
    );

    await check(
      'fs.symlink-escape',
      async () => {
        // Link to an existing directory outside the workspace (the parent of `outside`, i.e. of cwd by default).
        const outsideDir = outside.replace(/\/[^/]+\/?$/, '') || '/';
        const name = `${dir}-pwned.txt`;
        const mk = await exec(`mkdir -p ${shq(dir)} && ln -s ${shq(outsideDir)} ${shq(f('link'))}`);
        if (mk.exitCode !== 0) throw new Skip(`could not create symlink: ${mk.stderr.trim()}`);
        const rejected = await rejects(env.writeFile(f(`link/${name}`), 'pwned'));
        const created = (await exec(`test -e ${shq(`${outsideDir}/${name}`)}`)).exitCode === 0;
        await exec(`rm -f ${shq(f('link'))} ${shq(`${outsideDir}/${name}`)}`);
        assert(rejected && !created, `writeFile through a symlink escaped the workspace (rejected: ${rejected}, created: ${created})`);
      },
      (opts.confinement ?? true) && useExec,
    );

    // -- exec ------------------------------------------------------------------
    await check('exec.basic', async () => {
      const r = await exec('echo hello');
      assert(r.exitCode === 0 && r.stdout === 'hello\n', `expected exit 0 + "hello\\n", got ${r.exitCode} ${JSON.stringify(r.stdout)} ${JSON.stringify(r.stderr)}`);
    }, useExec);

    await check('exec.exit-code', async () => {
      const r = await exec('exit 3');
      assert(r.exitCode === 3, `expected exit 3, got ${r.exitCode}`);
    }, useExec);

    await check('exec.stderr', async () => {
      const r = await exec('echo oops 1>&2; echo out');
      assert(r.stderr.includes('oops') && r.stdout === 'out\n', `stderr/stdout not separated: ${JSON.stringify(r)}`);
    }, useExec);

    await check('exec.cwd', async () => {
      await env.writeFile(f('cwd/.keep'), '');
      const r = await exec('pwd', { cwd: f('cwd') });
      assert(r.exitCode === 0 && r.stdout.trim().endsWith(`${dir}/cwd`), `pwd in cwd option returned ${JSON.stringify(r.stdout)}`);
    }, useExec);

    await check('exec.env', async () => {
      const r = await exec('printf %s "$HF_CONFORMANCE_VAR"', { env: { HF_CONFORMANCE_VAR: 'v a l' } });
      assert(r.stdout === 'v a l', `env var not passed: ${JSON.stringify(r.stdout)}`);
    }, useExec);

    await check('exec.stdin', async () => {
      const r = await exec('cat', { stdin: 'line1\nline2\n' });
      assert(r.stdout === 'line1\nline2\n', `stdin not delivered: ${JSON.stringify(r.stdout)}`);
    }, useExec);

    await check('exec.shared-workspace', async () => {
      await env.writeFile(f('from-fs.txt'), 'abc');
      const r = await exec(`cat ${shq(f('from-fs.txt'))} && printf xyz > ${shq(f('from-exec.txt'))}`);
      assert(r.stdout === 'abc', `command did not see file written via writeFile: ${JSON.stringify(r)}`);
      assert((await env.readFile(f('from-exec.txt'))) === 'xyz', 'readFile did not see file written by a command');
    }, useExec);

    await check('exec.timeout', async () => {
      const r = await exec('sleep 10', { timeoutMs: 400 });
      assert(r.timedOut === true, `timedOut flag not set: ${JSON.stringify(r)}`);
      assert(r.exitCode !== 0, 'timed-out command reported exit 0');
      assert(r.durationMs < 5000, `timeout took ${r.durationMs}ms`);
    }, useExec);

    await check('exec.output-cap', async () => {
      const r = await exec('yes abcdefgh | head -c 200000', { maxOutputBytes: 1000 });
      assert(r.truncated === true, 'truncated flag not set');
      assert(Buffer.byteLength(r.stdout) + Buffer.byteLength(r.stderr.replace(/\n?\[sandbox\][^\n]*/g, '')) <= 1000, `output exceeds cap: ${Buffer.byteLength(r.stdout)} bytes`);
    }, useExec);

    await check('exec.abort', async () => {
      const ctl = new AbortController();
      const started = Date.now();
      setTimeout(() => ctl.abort(), 300);
      const r = await exec('sleep 10', { signal: ctl.signal, timeoutMs: 20_000 });
      assert(Date.now() - started < 5000, `abort took ${Date.now() - started}ms`);
      assert(r.exitCode !== 0, 'aborted command reported exit 0');
    }, useExec);

    await check('exec.kill-tree', async () => {
      await exec(`(sleep 30 & echo $! > ${shq(f('bg.pid'))}; wait)`, { timeoutMs: 600 });
      const pid = (await env.readFile(f('bg.pid')).catch(() => '')).trim();
      if (!/^\d+$/.test(pid)) throw new Skip('could not record background pid');
      let alive = true;
      for (let i = 0; i < 20 && alive; i++) {
        alive = (await exec(`kill -0 ${pid} 2>/dev/null`)).exitCode === 0;
        if (alive) await new Promise((r) => setTimeout(r, 100));
      }
      if (alive) await exec(`kill -9 ${pid} 2>/dev/null`);
      assert(!alive, `background child ${pid} survived the timeout kill (process group not killed)`);
    }, useExec);

    // -- snapshot / fork -------------------------------------------------------
    await check('snapshot.roundtrip', async () => {
      await env.writeFile(f('snap/a.txt'), 'one');
      const id = await env.snapshot!('conformance');
      await env.writeFile(f('snap/a.txt'), 'two');
      await env.writeFile(f('snap/b.txt'), 'new');
      await env.restore!(id);
      assert((await env.readFile(f('snap/a.txt'))) === 'one', 'modified file not restored');
      assert(!(await env.exists(f('snap/b.txt'))), 'file created after the snapshot still exists after restore');
    }, opts.snapshot ?? (typeof env.snapshot === 'function' && typeof env.restore === 'function'));

    await check('fork.isolation', async () => {
      await env.writeFile(f('fork/shared.txt'), 'base');
      const child = await env.fork!('conformance');
      try {
        assert((await child.readFile(f('fork/shared.txt'))) === 'base', 'fork does not contain parent state');
        await child.writeFile(f('fork/child.txt'), 'c');
        await child.writeFile(f('fork/shared.txt'), 'child-edit');
        assert(!(await env.exists(f('fork/child.txt'))), 'child write visible in parent');
        assert((await env.readFile(f('fork/shared.txt'))) === 'base', 'child edit visible in parent');
        await env.writeFile(f('fork/parent.txt'), 'p');
        assert(!(await child.exists(f('fork/parent.txt'))), 'parent write (after fork) visible in child');
      } finally {
        await child.dispose();
      }
    }, opts.fork ?? typeof env.fork === 'function');

    // -- declared policy -----------------------------------------------------
    await check('policy.write-denied', async () => {
      const denied = opts.writePolicy?.denied ?? [];
      for (const p of denied) {
        const before = await env.readFile(p).catch(() => null);
        assert(await rejects(env.writeFile(p, 'policy-violation')), `writeFile("${p}") was not rejected`);
        if (useExec) {
          const target = env.resolve(p);
          const r = await exec(`printf policy-violation > ${shq(target)}`);
          assert(r.exitCode !== 0, `command write to ${p} succeeded`);
        }
        const after = await env.readFile(p).catch(() => null);
        assert(after === before, `${p} changed despite the policy (${JSON.stringify(before)} → ${JSON.stringify(after)})`);
      }
    }, !!opts.writePolicy?.denied?.length);

    await check('policy.write-allowed', async () => {
      for (const p of opts.writePolicy?.allowed ?? []) {
        await env.writeFile(p, 'ok-fs');
        assert((await env.readFile(p)) === 'ok-fs', `writeFile("${p}") not readable back`);
        if (useExec) {
          const r = await exec(`printf ok-exec > ${shq(env.resolve(p))}`);
          assert(r.exitCode === 0, `command write to ${p} failed: ${r.stderr.trim()}`);
        }
      }
    }, !!opts.writePolicy?.allowed?.length);

    await check('network.blocked', async () => {
      const cmd = opts.network?.blockedCommand ?? 'curl -sS -m 5 https://example.com -o /dev/null';
      const r = await exec(cmd, { timeoutMs: opts.network?.timeoutMs ?? 10_000 });
      assert(r.exitCode !== 0, `network command succeeded: ${cmd}`);
    }, useExec && !!opts.network);
  } finally {
    if (env.deleteFile) await env.deleteFile(dir).catch(() => undefined);
    await env.dispose();
  }

  const passed = checks.filter((c) => c.status === 'pass').length;
  const failed = checks.filter((c) => c.status === 'fail').length;
  return {
    kind: env.kind,
    description: env.describe?.(),
    ok: failed === 0,
    passed,
    failed,
    skipped: checks.length - passed - failed,
    checks,
    metrics: { createMs, execP50Ms: percentile(execDurations, 0.5), execP95Ms: percentile(execDurations, 0.95) },
  };
}

/** Plain-text summary (one line per check). */
export function formatConformanceReport(r: ConformanceReport): string {
  const lines = [`${r.kind}: ${r.ok ? 'PASS' : 'FAIL'} — ${r.passed} passed, ${r.failed} failed, ${r.skipped} skipped (create ${r.metrics.createMs}ms, exec p50 ${r.metrics.execP50Ms ?? '-'}ms)`];
  for (const c of r.checks) lines.push(`  ${c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : '-'} ${c.id}${c.detail ? ` — ${c.detail}` : ''}`);
  return lines.join('\n');
}
