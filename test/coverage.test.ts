// The coverage map's recording: test/coverage-preload.ts in each process
// writes the functions that ran, as it runs and at exit, and
// test/coverage.ts merges the dumps. The preload never changes how a signal
// ends a process: one a signal ends while idle counts with what it wrote;
// one it ends mid-work, or before its first write, leaves its test file
// incomplete, as does a test file whose own process wrote nothing.
// Real processes, no session.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, tempDir, WAIT_BUDGET_MS, waitUntil } from './base.ts';
import { markTeardown, mergeCoverage, teardownName } from './coverage.ts';
import { spawnSync } from '../src/spawn.ts';
import { withStdio } from '../src/stdio.ts';
import { bwrapStatus } from '../src/lanes.ts';

const bw = bwrapStatus();
const noBwrap = 'problem' in bw ? `bubblewrap cannot run here: ${bw.problem}` : false;

const WORK = 'test/fixtures/coverage/work.ts';
const PRELOAD = pathToFileURL(join(ROOT, 'test', 'coverage-preload.ts')).href;

/**
 * Kills a fixture when its test ends, whatever happened: one left running
 * holds its pipe to this process open, and node --test then waits for this
 * file forever (as on 2026-12-08, when a throw before a test's own kill left
 * one waiting at a gate whose directory was gone).
 */
function killedAtEnd(t: TestContext, child: ChildProcess): ChildProcess {
  t.after(() => {
    child.kill('SIGKILL');
  });
  return child;
}

/**
 * Resolves once the fixture writes its first output, its ready line; fails
 * if its output ends first, as when it exited, rather than waiting forever.
 */
async function ready(child: ChildProcess): Promise<void> {
  const said = await Promise.race([once(child.stdout!, 'data').then(() => true), once(child.stdout!, 'end').then(() => false)]);
  if (!said) throw new Error(`the fixture (${child.spawnargs.slice(3).join(' ')}) ended its output before it said it was ready`);
}

/**
 * Runs the fixture under the preload for a test file, ended as given (idle:
 * signalled once its marker is gone; busy: signalled as it works), and
 * resolves with how it ended.
 */
async function work(t: TestContext, dir: string, file: string | null, end: 'exit' | 'idle' | 'busy'): Promise<{ code: number | null; signal: string | null }> {
  // The coverage preload, with src/stdio.ts after it so the child's output reaches its pipe inside an agent's sandbox.
  const env: NodeJS.ProcessEnv = withStdio({ ...process.env, CALLBOARD_TEST_COVERAGE: dir, NODE_OPTIONS: `--import=${PRELOAD}` });
  delete env['NODE_TEST_CONTEXT'];
  delete env['CALLBOARD_TEST_COVERAGE_FILE'];
  if (file) env['CALLBOARD_TEST_COVERAGE_FILE'] = file;
  const child = killedAtEnd(t, spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, WORK), ...(end === 'exit' ? [] : [end])], { env, stdio: ['ignore', 'pipe', 'inherit'] }));
  const exited = once(child, 'exit') as Promise<[number | null, string | null]>;
  if (end !== 'exit') {
    await ready(child);
    if (end === 'idle') await waitUntil('the process to write all it ran', () => markerOf(dir, child.pid!) === null);
    child.kill('SIGTERM');
  }
  const [code, signal] = await exited;
  return { code, signal };
}

/** The file of a process, named <pid>-<thread>-<token>, with this extension. */
function fileOf(dir: string, pid: number, ext: string): string | null {
  const n = readdirSync(dir).find((f) => f.startsWith(`${pid}-0-`) && f.endsWith(ext));
  return n ? join(dir, n) : null;
}

/** Whether a marker says its process has work it has not written. */
const unwritten = (path: string) => !readFileSync(path, 'utf8').startsWith('idle\n');

/** The marker of a process, while it says the process has unwritten work. */
function markerOf(dir: string, pid: number): string | null {
  const m = fileOf(dir, pid, '.dirty');
  return m && unwritten(m) ? m : null;
}

/** Marks a test file's own process as having written a finished dump. */
function root(dir: string, file: string, n: number): void {
  writeFileSync(join(dir, `${n}-0.json`), JSON.stringify({ file, argv: [`/r/${file}`], root: true, done: true, scripts: {} }));
}

test('each process writes the functions that ran for its test file; one a signal ends while idle counts with what it wrote, one it ends mid-work leaves its file incomplete', async (t) => {
  const dir = tempDir(t);
  const tests = ['test/e2e-a.test.ts', 'test/e2e-b.test.ts', 'test/e2e-c.test.ts'];
  assert.deepEqual(await work(t, dir, tests[0]!, 'exit'), { code: 0, signal: null });
  assert.deepEqual(await work(t, dir, tests[1]!, 'idle'), { code: null, signal: 'SIGTERM' }, 'the signal ends the process as it would without the preload');
  assert.deepEqual(await work(t, dir, tests[2]!, 'busy'), { code: null, signal: 'SIGTERM' });
  assert.deepEqual(await work(t, dir, null, 'exit'), { code: 0, signal: null });
  const dumps = readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as { file: string; done: boolean });
  assert.deepEqual(dumps.map((d) => [d.file, d.done]).sort(), [[tests[0], true], [tests[1], false], [tests[2], false]], 'a process for no test file writes nothing');
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.dirty') && unwritten(join(dir, n))).length, 1, 'only the process ended mid-work left its marker saying so');
  tests.forEach((f, i) => root(dir, f, 900 + i));

  const map = mergeCoverage(dir, tests);
  assert.deepEqual({ incomplete: map.incomplete, cut: map.cut }, { incomplete: [tests[2]], cut: [tests[1]] });
  const fns = map.files[WORK];
  assert.ok(fns, Object.keys(map.files).join(', '));
  const text = readFileSync(join(ROOT, WORK), 'utf8');
  const named = (name: string) => fns.find((f) => text.slice(f[0], f[1]).startsWith(`function ${name}`));
  // The top level comes first; it runs past the file's end, over the sourceURL comment Node's type stripping appends.
  assert.ok(fns[0]![0] === 0 && fns[0]![1] >= text.length, `the top level comes first: ${fns[0]}`);
  assert.deepEqual(fns[0]![2], [0, 1, 2], 'all three loaded it');
  assert.deepEqual(named('used')?.[2], [0, 1, 2], 'what the process ended mid-work wrote still counts');
  assert.deepEqual(named('unused')?.[2], [], 'known, and run by none');
});

test('a test file is incomplete when a process of it wrote nothing but its start, when its own process wrote nothing, or when a dump is broken', (t) => {
  const dir = tempDir(t);
  const tests = ['test/e2e-a.test.ts', 'test/e2e-b.test.ts', 'test/e2e-c.test.ts'];
  const hook = ['/r/src/cli.ts', 'hook'];
  root(dir, tests[0]!, 10);
  root(dir, tests[1]!, 11);
  writeFileSync(join(dir, '1-0.json'), JSON.stringify({ file: tests[0], argv: hook, done: true, scripts: { 'src/a.ts': [[0, 10, 1]] } }));
  // The same command, killed before its first write: what another run of it ran says nothing of what this one did.
  writeFileSync(join(dir, '2-0.json'), JSON.stringify({ file: tests[0], argv: hook, done: false }));
  writeFileSync(join(dir, '2-0.dirty'), '');
  writeFileSync(join(dir, '3-0.json'), JSON.stringify({ file: tests[1], argv: ['/r/src/cli.ts', 'watch'], done: true, scripts: {} }));
  // tests[2] ran a process, but its own process wrote nothing.
  writeFileSync(join(dir, '4-0.json'), JSON.stringify({ file: tests[2], argv: hook, done: true, scripts: {} }));
  const map = mergeCoverage(dir, tests);
  assert.deepEqual({ incomplete: map.incomplete, cut: map.cut, files: map.files }, { incomplete: [tests[0], tests[2]], cut: [], files: { 'src/a.ts': [[0, 10, [0]]] } });
  assert.deepEqual(mergeCoverage(join(dir, 'none'), tests.slice(0, 2)).incomplete, tests.slice(0, 2), 'no dumps at all: nothing is known');
  writeFileSync(join(dir, '3-0.json'), '{"file": "test/e2e-a');
  assert.deepEqual(mergeCoverage(dir, tests).incomplete, tests);
});

/** Starts the fixture in a mode under the preload, for a test file and a Callboard home, once it says it is ready; it is killed when the test ends. */
async function started(t: TestContext, dir: string, file: string, home: string, args: string[]): Promise<ChildProcess> {
  const env: NodeJS.ProcessEnv = withStdio({ ...process.env, CALLBOARD_TEST_COVERAGE: dir, NODE_OPTIONS: `--import=${PRELOAD}`, CALLBOARD_TEST_COVERAGE_FILE: file, CALLBOARD_HOME: home });
  delete env['NODE_TEST_CONTEXT'];
  const child = killedAtEnd(t, spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, WORK), ...args], { env, stdio: ['ignore', 'pipe', 'inherit'] }));
  await ready(child);
  return child;
}

test('the teardown mark waits for work its home began in the body; work begun after it does not count against the file', async (t) => {
  const dir = tempDir(t);
  const tests = ['test/e2e-a.test.ts', 'test/e2e-b.test.ts'];
  tests.forEach((f, i) => root(dir, f, 900 + i));
  const saved = process.env['CALLBOARD_TEST_COVERAGE'];
  process.env['CALLBOARD_TEST_COVERAGE'] = dir;
  t.after(() => {
    if (saved === undefined) delete process.env['CALLBOARD_TEST_COVERAGE'];
    else process.env['CALLBOARD_TEST_COVERAGE'] = saved;
  });
  // A process working since the body: the mark waits for it, up to its budget, and not for one that died.
  const busy = await started(t, dir, tests[0]!, '/h/one', ['busy']);
  let began = Date.now();
  markTeardown('/h/one', 400);
  assert.ok(Date.now() - began >= 350, 'it waited out its budget for the working process');
  busy.kill('SIGTERM');
  await once(busy, 'exit');
  began = Date.now();
  markTeardown('/h/one', 5000);
  assert.ok(Date.now() - began < 2000, 'a dead process is no work to wait for');

  // A process idle at the mark that begins work after it, and dies in it.
  const gate = join(dir, 'go');
  const late = await started(t, dir, tests[1]!, '/h/two', ['late', gate]);
  markTeardown('/h/two', 5000);
  writeFileSync(gate, '');
  await once(late.stdout!, 'data');
  late.kill('SIGTERM');
  await once(late, 'exit');
  assert.match(readFileSync(markerOf(dir, late.pid!)!, 'utf8'), /^teardown\n\/h\/two\n *$/);

  const map = mergeCoverage(dir, tests);
  assert.deepEqual({ incomplete: map.incomplete, cut: map.cut }, { incomplete: [tests[0]], cut: [tests[1]] });
});

test('processes with the same pid in two pid namespaces, as in two lanes, each keep their own dump', { skip: noBwrap }, async (t) => {
  const dir = tempDir(t);
  const env: NodeJS.ProcessEnv = withStdio({ ...process.env, CALLBOARD_TEST_COVERAGE: dir, NODE_OPTIONS: `--import=${PRELOAD}`, CALLBOARD_TEST_COVERAGE_FILE: 'test/e2e-a.test.ts' });
  delete env['NODE_TEST_CONTEXT'];
  // Each its own pid namespace, so each process has the same pid, 2.
  const run = () => {
    const p = killedAtEnd(t, spawn((bw as { path: string }).path, ['--unshare-pid', '--dev-bind', '/', '/', process.execPath, '--disable-warning=ExperimentalWarning', join(ROOT, WORK)], { env, stdio: 'ignore' }));
    return once(p, 'exit') as Promise<[number | null, string | null]>;
  };
  assert.deepEqual(await Promise.all([run(), run()]), [[0, null], [0, null]]);
  const dumps = readdirSync(dir).filter((n) => n.endsWith('.json'));
  assert.equal(new Set(dumps.map((n) => n.split('-')[0])).size, 1, `the two had the same pid: ${dumps.join(', ')}`);
  assert.deepEqual(dumps.map((n) => (JSON.parse(readFileSync(join(dir, n), 'utf8')) as { done: boolean }).done), [true, true], 'both dumps are there, each written at exit');
});

// A deadline of its own: a fixture alive but silent would otherwise hold its waits, and its siblings, forever.
test('the fixture exits by itself once the directory of the file it waits for is gone, at its gate or at work toward go', { timeout: WAIT_BUDGET_MS }, async (t) => {
  const tmp = tempDir(t);
  const dir = join(tmp, 'coverage');
  mkdirSync(dir);
  const gone = (name: string) => {
    mkdirSync(join(tmp, name));
    return join(tmp, name, 'file');
  };
  const exited = (p: ChildProcess) => waitUntil('the fixture to exit', () => (p.exitCode !== null || p.signalCode !== null) && [p.exitCode, p.signalCode], { budget: 20_000 });
  // Each waits at a gate in a directory of its own, removed as a test's temp directory is.
  const at = await Promise.all([['after', gone('a')], ['late', gone('b')], ['hold', gone('c'), join(tmp, 'go')]].map((args) => started(t, dir, 'test/e2e-a.test.ts', '/h/one', args)));
  // One past its gate, working until go, whose directory goes.
  const go = gone('d');
  const working = await started(t, dir, 'test/e2e-a.test.ts', '/h/one', ['hold', join(tmp, 'open'), go]);
  const out = readLines(working);
  writeFileSync(join(tmp, 'open'), '');
  await out('working');
  for (const d of ['a', 'b', 'c', 'd']) rmSync(join(tmp, d), { recursive: true });
  for (const p of [...at, working]) assert.deepEqual(await exited(p), [3, null], `${p.spawnargs.slice(3).join(' ')}: it exits 3, not as a fixture whose wait ended`);
});

test('a process whose coverage directory is gone stops recording, and exits once its work is done', async (t) => {
  const dir = join(tempDir(t), 'coverage');
  mkdirSync(dir);
  const gate = join(dir, '..', 'go');
  const p = await started(t, dir, 'test/e2e-a.test.ts', '/h/one', ['after', gate]);
  const exited = once(p, 'exit') as Promise<[number | null, string | null]>;
  // The preload may be writing its dump in it: a file it adds while a removal empties the directory fails the removal
  // (ENOTEMPTY), however often it retries on a busy machine. A rename takes the path away at once, whatever is
  // written; the directory goes with the test's temp directory, once the process has exited.
  renameSync(dir, join(dir, '..', 'coverage.gone'));
  writeFileSync(gate, '');
  // It used to schedule its write again after each one that failed, so it never ran out of work and never exited.
  let timer: NodeJS.Timeout | undefined;
  const ended = await Promise.race([exited, new Promise<null>((r) => (timer = setTimeout(() => r(null), 15_000)))]);
  clearTimeout(timer);
  assert.deepEqual(ended, [0, null]);
});

test('a process whose write fails writes no more until exit, then writes all it ran; ended by a signal first, its file is incomplete', async (t) => {
  const dir = join(tempDir(t), 'coverage');
  mkdirSync(dir);
  const tests = ['test/e2e-a.test.ts', 'test/e2e-b.test.ts'];
  tests.forEach((f, i) => root(dir, f, 900 + i));
  const gate = join(dir, '..', 'go');
  /** Starts the fixture, makes its dump's writes fail until a write of new work has failed, and lets them work again. */
  const failOnce = async (file: string, step: string) => {
    const p = await started(t, dir, file, '/h/one', ['after', gate, step]);
    const out = readLines(p);
    const exited = once(p, 'exit') as Promise<[number | null, string | null]>;
    // From a clean dump: its marker says idle, so the next callback has to mark while writes fail.
    await waitUntil('the process to write all it ran', () => markerOf(dir, p.pid!) === null);
    // The temp paths a write goes through, the dump's and the marker's, taken by directories: a write by path fails,
    // as in a directory that refuses new files, whatever the process's privileges (a chmod of the directory would not
    // stop one running as root). Only a marker kept open can still be set.
    const name = fileOf(dir, p.pid!, '.json')!.slice(0, -'.json'.length);
    const blocked = [`${name}.json.tmp`, `${name}.dirty.tmp`];
    for (const b of blocked) mkdirSync(b);
    try {
      // Something new runs, so its write is tried (a write of nothing new is skipped), in an immediate after that
      // callback, so before the next tick's.
      writeFileSync(step, '');
      await out('stepped');
      await out('tick');
      await out('tick');
    } finally {
      for (const b of blocked) rmSync(b, { recursive: true });
    }
    return { p, exited };
  };
  const first = await failOnce(tests[0]!, join(dir, '..', 'step-a'));
  const killed = await failOnce(tests[1]!, join(dir, '..', 'step-b'));
  // A write that failed lost what ran since the last one: a signal now leaves the file incomplete, though idle.
  killed.p.kill('SIGKILL');
  assert.deepEqual(await killed.exited, [null, 'SIGKILL']);
  assert.ok(markerOf(dir, killed.p.pid!), 'its marker says it has unwritten work');
  // One that exits writes all it ran, late() included, which it ran once writes worked again.
  writeFileSync(gate, '');
  assert.deepEqual(await first.exited, [0, null]);
  assert.equal(fileOf(dir, first.p.pid!, '.dirty'), null, 'its marker is gone');

  const map = mergeCoverage(dir, tests);
  assert.deepEqual({ incomplete: map.incomplete, cut: map.cut }, { incomplete: [tests[1]], cut: [] });
  const text = readFileSync(join(ROOT, WORK), 'utf8');
  const late = map.files[WORK]?.find((f) => text.slice(f[0], f[1]).startsWith('function late'));
  assert.deepEqual(late?.[2], [0], 'the write at exit holds late()');
});

test('a write that fails keeps the marker as it was: work begun in the body still counts against the file, though teardown began since', async (t) => {
  const dir = tempDir(t);
  const file = 'test/e2e-a.test.ts';
  root(dir, file, 900);
  const gate = join(dir, 'gate');
  const go = join(dir, 'go');
  const p = await started(t, dir, file, '/h/one', ['hold', gate, go]);
  await waitUntil('the process to write all it ran', () => markerOf(dir, p.pid!) === null);
  const out = readLines(p);
  writeFileSync(gate, '');
  await out('working');
  const marker = markerOf(dir, p.pid!);
  assert.match(readFileSync(marker!, 'utf8'), /^body\n/);
  // Teardown begins while that work runs, and the dump's next write fails: its temp path is taken.
  writeFileSync(join(dir, teardownName('/h/one')), '');
  mkdirSync(`${fileOf(dir, p.pid!, '.json')!}.tmp`);
  writeFileSync(go, '');
  await out('done');
  p.kill('SIGKILL');
  await once(p, 'exit');
  assert.match(readFileSync(marker!, 'utf8'), /^body\n/, 'the work began in the body');
  assert.deepEqual(mergeCoverage(dir, [file]).incomplete, [file]);
});

/**
 * Resolves, each time it is called, once the process has printed that line
 * since the last; fails once its output ends without it.
 */
function readLines(p: ChildProcess): (line: string) => Promise<void> {
  const seen: string[] = [];
  let rest = '';
  let ended = false;
  let waiter: (() => void) | null = null;
  p.stdout!.on('data', (chunk: Buffer) => {
    const lines = (rest + chunk.toString()).split('\n');
    rest = lines.pop()!;
    seen.push(...lines);
    waiter?.();
  });
  p.stdout!.on('end', () => {
    ended = true;
    waiter?.();
  });
  return (line) => new Promise((resolve, reject) => {
    const look = () => {
      const i = seen.indexOf(line);
      if (i < 0) {
        if (ended) {
          waiter = null;
          reject(new Error(`the fixture (${p.spawnargs.slice(3).join(' ')}) ended its output without saying "${line}"`));
        }
        return;
      }
      seen.splice(0, i + 1);
      waiter = null;
      resolve();
    };
    waiter = look;
    look();
  });
}

test('a module run from its stripped copy is covered as the same spans as one Node strips', (t) => {
  const maps = ['on', 'off'].map((copies) => {
    const tmp = tempDir(t);
    const dir = join(tmp, 'coverage');
    mkdirSync(dir);
    // Its copies go in a directory of its own: the run's may be one with copies off.
    const env = withStdio({ ...process.env, CALLBOARD_CODE_COPIES: copies, CALLBOARD_CODE_DIR: join(tmp, 'code'), CALLBOARD_TEST_COVERAGE: dir, NODE_OPTIONS: `--import=${PRELOAD}`, CALLBOARD_TEST_COVERAGE_FILE: 'test/e2e-a.test.ts' });
    delete env['NODE_TEST_CONTEXT'];
    assert.equal(spawnSync(join(ROOT, 'bin', 'callboard'), ['help'], { env, stdio: 'ignore' }).status, 0);
    const [dump] = readdirSync(dir).filter((n) => n.endsWith('.json'));
    const { scripts } = JSON.parse(readFileSync(join(dir, dump!), 'utf8')) as { scripts: Record<string, [number, number, number][]> };
    return Object.fromEntries(Object.entries(scripts).filter(([f]) => f.endsWith('.ts')).map(([f, spans]) => [f, spans.map(String).sort()]));
  });
  assert.ok(Object.keys(maps[0]!).length > 100);
  assert.deepEqual(maps[0], maps[1]);
});
