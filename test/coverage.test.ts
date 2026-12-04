// The coverage map's recording: test/coverage-preload.ts in each process
// writes the functions that ran, at exit or on SIGTERM, and test/coverage.ts
// merges the dumps; a process killed outright leaves its test file
// incomplete. Real processes, no session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, tempDir } from './helpers.ts';
import { mergeCoverage } from './coverage.ts';

const WORK = 'test/fixtures/coverage/work.ts';
const PRELOAD = pathToFileURL(join(ROOT, 'test', 'coverage-preload.ts')).href;

/** Runs the fixture under the preload for a test file, ended as given, and resolves with how it ended. */
async function work(dir: string, file: string | null, end: 'exit' | 'SIGTERM' | 'SIGKILL'): Promise<{ code: number | null; signal: string | null }> {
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

test('each process writes the functions that ran for its test file, at exit or on SIGTERM, which still ends it', async (t) => {
  const dir = tempDir(t);
  assert.deepEqual(await work(dir, 'test/e2e-a.test.ts', 'exit'), { code: 0, signal: null });
  assert.deepEqual(await work(dir, 'test/e2e-b.test.ts', 'SIGTERM'), { code: null, signal: 'SIGTERM' }, 'the signal still ends the process');
  assert.deepEqual(await work(dir, null, 'exit'), { code: 0, signal: null });
  const dumps = readdirSync(dir).map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as { file: string; done: boolean });
  assert.deepEqual(dumps.map((d) => [d.file, d.done]).sort(), [['test/e2e-a.test.ts', true], ['test/e2e-b.test.ts', true]], 'a process for no test file writes nothing');

  const map = mergeCoverage(dir, ['test/e2e-a.test.ts', 'test/e2e-b.test.ts']);
  assert.deepEqual(map.incomplete, []);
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

test('a process killed outright leaves its test file incomplete in the map', async (t) => {
  const dir = tempDir(t);
  await work(dir, 'test/e2e-a.test.ts', 'exit');
  assert.deepEqual(await work(dir, 'test/e2e-b.test.ts', 'SIGKILL'), { code: null, signal: 'SIGKILL' });
  const map = mergeCoverage(dir, ['test/e2e-a.test.ts', 'test/e2e-b.test.ts']);
  assert.deepEqual(map.incomplete, ['test/e2e-b.test.ts']);
  assert.deepEqual(map.files[WORK]![0]![2], [0], 'what the killed process ran is not known');
});
