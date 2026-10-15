import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { synthchronSuite, type GradeContext } from '../src/evals/index.ts';

// A stand-in for the Python package with the same CLI contract: `generate` writes the
// full instance, the task half and the puzzle; `score` prints the Score JSON.
const FAKE_MAIN = String.raw`
import json, sys
args = sys.argv[1:]
def opt(name):
    return args[args.index(name) + 1]
TRUTH = "((A,B),C);"
if args[0] == "generate":
    seed = int(opt("--seed"))
    task = {"schema_version": 1, "instance_id": "sc-%08x" % seed, "n_lects": 3, "notes": [],
            "lects": {"A": [{"form": "pata", "gloss": "foot"}], "B": [{"form": "fata", "gloss": "foot"}], "C": [{"form": "pada", "gloss": "foot"}]}}
    json.dump({"task": task, "truth": {"tree": {"newick": TRUTH}}, "flags": args}, open(opt("--out"), "w"))
    json.dump(task, open(opt("--task-out"), "w"))
    open(opt("--prompt-out"), "w").write("puzzle for seed %d\n" % seed)
elif args[0] == "score":
    inst = json.load(open(args[1]))
    ans = json.load(open(opt("--answer")))
    exact = ans.get("tree") in (inst["truth"]["tree"]["newick"], "(A,B);")
    dropped = ans.get("tree") == "(A,B);"
    print(json.dumps({"valid": True, "error": "leaf set mismatch" if dropped else None,
        "leaf_set_ok": not dropped, "leaves_expected": ["A", "B", "C"], "leaves_given": ["A", "B"] if dropped else ["A", "B", "C"],
        "topology": {"rf_rooted": 0 if exact else 2, "rf_rooted_max": 4, "similarity": 1.0 if exact else 0.5, "unrooted_similarity": 1.0, "exact": exact},
        "clades": {"precision": 1, "recall": 1 if exact else 0.5, "f1": 1 if exact else 0.67, "correct": ["A+B"] if exact else [], "missed": [] if exact else ["A+B"], "spurious": [] if exact else ["B+C"]}}))
`;

async function fakePackage(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-synthchron-'));
  await mkdir(path.join(dir, 'synthchron'));
  await writeFile(path.join(dir, 'synthchron', '__init__.py'), '');
  await writeFile(path.join(dir, 'synthchron', '__main__.py'), FAKE_MAIN);
  await writeFile(path.join(dir, 'synthchron', 'sca.py'), '# applier\n');
  return dir;
}

const ctx = (env: MemoryEnvironment) => ({ env }) as unknown as GradeContext;

test('synthchronSuite: one task per seed, workspace holds the task half only, truth stays on the host', async () => {
  const pkg = await fakePackage();
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'synth-truth-'));
  try {
    const suite = await synthchronSuite({ packageDir: pkg, seeds: [3, 4], workDir, gen: { tips: 3, stress: 'random', 'no-deletion': true, 'warn-all': false } });
    assert.deepEqual(suite.tasks.map((t) => t.id), ['sc-00000003', 'sc-00000004']);
    const t = suite.tasks[0];
    assert.deepEqual(Object.keys(t.files!).sort(), ['task/puzzle.md', 'task/task.json', 'task/wordlists/A.tsv', 'task/wordlists/B.tsv', 'task/wordlists/C.tsv', 'tools/sca.py']);
    assert.equal(t.files!['task/wordlists/B.tsv'], 'form\tgloss\nfata\tfoot\n');
    assert.ok(Object.values(t.files!).every((c) => !c.includes('((A,B),C);')), 'no workspace file carries the true tree');
    assert.equal(t.env, 'local-temp');
    assert.match(t.prompt, /tools\/sca\.py/);
    assert.match(t.prompt, /answer\.json/);
    // Generator flags pass through; `false` drops a flag.
    const inst = JSON.parse(await readFile(path.join(workDir, 'seed-3.instance.json'), 'utf8'));
    assert.deepEqual(inst.flags.slice(inst.flags.indexOf('--tips')), ['--tips', '3', '--stress', 'random', '--no-deletion']);
    assert.ok((await readdir(workDir)).includes('seed-4.instance.json'));
  } finally {
    await rm(pkg, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  }
});

test('synthchronGrader: exact tree passes, a wrong tree scores partial credit, a missing answer fails', async () => {
  const pkg = await fakePackage();
  try {
    const suite = await synthchronSuite({ packageDir: pkg, seeds: [1] });
    const g = suite.tasks[0].graders[0];
    const right = await g.verify(ctx(new MemoryEnvironment({ 'answer.json': '{"tree": "((A,B),C);", "split_order": []}' })));
    assert.equal(right.pass, true);
    assert.equal(right.score, 1);
    assert.match(right.feedback, /topology 1\.00 \(rooted RF 0\/4, exact\)/);
    const wrong = await g.verify(ctx(new MemoryEnvironment({ 'answer.json': '{"tree": "(A,(B,C));"}' })));
    assert.equal(wrong.pass, false);
    assert.equal(wrong.score, 0.5);
    assert.match(wrong.feedback, /missed A\+B; spurious B\+C/);
    const loose = await (await synthchronSuite({ packageDir: pkg, seeds: [1], passAt: 0.5 })).tasks[0].graders[0].verify(ctx(new MemoryEnvironment({ 'answer.json': '{"tree": "(A,(B,C));"}' })));
    assert.equal(loose.pass, true, 'passAt lowers the bar to partial topology');
    // Dropping a language must not pass even when the remaining tree is "exact" on the shared leaves.
    const dropped = await g.verify(ctx(new MemoryEnvironment({ 'answer.json': '{"tree": "(A,B);"}' })));
    assert.equal(dropped.pass, false);
    assert.ok(Math.abs(dropped.score! - 2 / 3) < 1e-9, `score ${dropped.score}`);
    assert.match(dropped.feedback, /leaf set mismatch: expected A,B,C, got A,B/);
    const none = await g.verify(ctx(new MemoryEnvironment({})));
    assert.equal(none.pass, false);
    assert.match(none.feedback, /answer\.json was not written/);
  } finally {
    await rm(pkg, { recursive: true, force: true });
  }
});

test('synthchronSuite: tools requested but the applier is missing is an error, tools: false drops it', async () => {
  const pkg = await fakePackage();
  try {
    await rm(path.join(pkg, 'synthchron', 'sca.py'));
    await assert.rejects(synthchronSuite({ packageDir: pkg, seeds: [1] }), /sca\.py is missing/);
    const suite = await synthchronSuite({ packageDir: pkg, seeds: [1], tools: false });
    assert.ok(!('tools/sca.py' in suite.tasks[0].files!));
    assert.doesNotMatch(suite.tasks[0].prompt, /sca\.py/);
  } finally {
    await rm(pkg, { recursive: true, force: true });
  }
});

// Against the real package when it is available (SYNTHCHRON_DIR=<checkout containing synthchron/>).
const real = process.env.SYNTHCHRON_DIR;
test('synthchronSuite against the real generator: no truth leaks, a polytomy is valid but not exact', { skip: !real || !existsSync(path.join(real, 'synthchron')) ? 'set SYNTHCHRON_DIR to run' : false }, async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'synth-real-'));
  try {
    const suite = await synthchronSuite({ packageDir: real!, seeds: [7], workDir, gen: { tips: 5 } });
    const t = suite.tasks[0];
    const inst = JSON.parse(await readFile(path.join(workDir, 'seed-7.instance.json'), 'utf8'));
    const truthNewick: string = inst.truth.tree.newick;
    const files = Object.entries(t.files!).filter(([p]) => p.startsWith('task/'));
    assert.ok(files.every(([, c]) => !c.includes(truthNewick)), 'true tree not in the workspace');
    assert.ok(!files.some(([, c]) => c.includes('"truth"') || c.includes('proto_form')), 'no truth fields in the workspace');
    const tips: string[] = inst.truth.tree.tips;
    const flat = await t.graders[0].verify(ctx(new MemoryEnvironment({ 'answer.json': JSON.stringify({ tree: `(${tips.join(',')});`, split_order: [tips.join('+')] }) })));
    assert.equal(flat.pass, false);
    assert.ok(flat.score! < 1);
    const exact = await t.graders[0].verify(ctx(new MemoryEnvironment({ 'answer.json': JSON.stringify({ tree: truthNewick, split_order: inst.truth.chronology_answer }) })));
    assert.equal(exact.pass, true, exact.feedback);
    // The real scorer restricts to shared leaves; the grader must still fail a dropped language.
    const pruned = await t.graders[0].verify(ctx(new MemoryEnvironment({ 'answer.json': JSON.stringify({ tree: `(${tips[0]},${tips[1]});` }) })));
    assert.equal(pruned.pass, false, pruned.feedback);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
