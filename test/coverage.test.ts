// The coverage map's recording: test/coverage-preload.ts in each process
// writes the functions that ran, as it runs and at exit, and
// test/coverage.ts merges the dumps. A process a signal ends counts with
// what it wrote last, and the preload never changes how a signal ends it;
// one that wrote nothing but its start leaves its test file incomplete.
// Real processes, no session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, tempDir } from './helpers.ts';
import { mergeCoverage } from './coverage.ts';

const WORK = 'test/fixtures/coverage/work.ts';
const PRELOAD = pathToFileURL(join(ROOT, 'test', 'coverage-preload.ts')).href;

/** Runs the fixture under the preload for a test file, ended as given, and resolves with how it ended. */
async function work(dir: string, file: string | null, end: 'exit' | 'SIGTERM'): Promise<{ code: number | null; signal: string | null }> {
  const env: NodeJS.ProcessEnv = { ...process.env, CALLBOARD_TEST_COVERAGE: dir, NODE_OPTIONS: `--import=${PRELOAD}` };
  delete env['NODE_TEST_CONTEXT'];
  delete env['CALLBOARD_TEST_COVERAGE_FILE'];
  if (file) env['CALLBOARD_TEST_COVERAGE_FILE'] = file;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, WORK), ...(end === 'exit' ? [] : ['hang'])], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  if (end !== 'exit') {
    await once(child.stdout!, 'data');
    child.kill(end);
  }
  const [code, signal] = (await once(child, 'exit')) as [number | null, string | null];
  return { code, signal };
}

test('each process writes the functions that ran for its test file; one a signal ends counts with what it wrote, and is listed as cut', async (t) => {
  const dir = tempDir(t);
  assert.deepEqual(await work(dir, 'test/e2e-a.test.ts', 'exit'), { code: 0, signal: null });
  assert.deepEqual(await work(dir, 'test/e2e-b.test.ts', 'SIGTERM'), { code: null, signal: 'SIGTERM' }, 'the signal ends the process as it would without the preload');
  assert.deepEqual(await work(dir, null, 'exit'), { code: 0, signal: null });
  const dumps = readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as { file: string; done: boolean });
  assert.deepEqual(dumps.map((d) => [d.file, d.done]).sort(), [['test/e2e-a.test.ts', true], ['test/e2e-b.test.ts', false]], 'a process for no test file writes nothing');

  const map = mergeCoverage(dir, ['test/e2e-a.test.ts', 'test/e2e-b.test.ts']);
  assert.deepEqual({ incomplete: map.incomplete, cut: map.cut }, { incomplete: [], cut: ['test/e2e-b.test.ts'] });
  const fns = map.files[WORK];
  assert.ok(fns, Object.keys(map.files).join(', '));
  const text = readFileSync(join(ROOT, WORK), 'utf8');
  const named = (name: string) => fns.find((f) => text.slice(f[0], f[1]).startsWith(`function ${name}`));
  // The top level comes first; it runs past the file's end, over the sourceURL comment Node's type stripping appends.
  assert.ok(fns[0]![0] === 0 && fns[0]![1] >= text.length, `the top level comes first: ${fns[0]}`);
  assert.deepEqual(fns[0]![2], [0, 1], 'both files loaded it');
  assert.deepEqual(named('used')?.[2], [0, 1]);
  assert.deepEqual(named('unused')?.[2], [], 'known, and run by neither');
});

test('a process that wrote nothing but its start counts as one of its file that ran the same command; with none, its file is incomplete', (t) => {
  const dir = tempDir(t);
  const tests = ['test/e2e-a.test.ts', 'test/e2e-b.test.ts'];
  const hook = ['/r/src/cli.ts', 'hook'];
  writeFileSync(join(dir, '1-0.json'), JSON.stringify({ file: tests[0], argv: hook, done: true, scripts: { 'src/a.ts': [[0, 10, 1]] } }));
  writeFileSync(join(dir, '2-0.json'), JSON.stringify({ file: tests[0], argv: hook, done: false }));
  writeFileSync(join(dir, '3-0.json'), JSON.stringify({ file: tests[1], argv: hook, done: false }));
  writeFileSync(join(dir, '4-0.json'), JSON.stringify({ file: tests[1], argv: ['/r/src/cli.ts', 'watch'], done: true, scripts: {} }));
  const map = mergeCoverage(dir, tests);
  assert.deepEqual({ incomplete: map.incomplete, cut: map.cut, files: map.files }, { incomplete: [tests[1]], cut: [tests[0]], files: { 'src/a.ts': [[0, 10, [0]]] } });
  writeFileSync(join(dir, '3-0.json'), '{"file": "test/e2e-a');
  assert.deepEqual(mergeCoverage(dir, tests).incomplete, tests);
});
