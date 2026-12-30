// test/file-times.ts: the order the unit phase starts its files in, and the
// times it keeps between runs. The runner's use of them is in
// test/runner.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './base.ts';
import tierTimes, { errorAnnotations, type FileTime } from './tier-times.ts';
import { withStdio } from '../src/stdio.ts';
import { inheritsTestOptions, longestFirst, ownTimes, readTimes, recordTimes, TIMES_FILE, timesDir } from './file-times.ts';

test('longestFirst: files with no time first, in the order given, then the rest longest first, a tie in the order given', () => {
  const times = new Map([['a', 10], ['b', 50], ['c', 50], ['d', 5]]);
  assert.deepEqual(longestFirst(['a', 'b', 'x', 'c', 'd', 'y'], times), ['x', 'y', 'b', 'c', 'a', 'd']);
  assert.deepEqual(longestFirst(['a', 'b'], new Map()), ['a', 'b'], 'with nothing recorded, the order given');
  assert.deepEqual(longestFirst([], times), []);
});

test('inheritsTestOptions: any spelling node reads as a test option, and what it cannot see into, keeps node --test', () => {
  for (const v of [
    '--test-name-pattern=a.CLI.file',
    '"--test-name-pattern=a CLI file"',
    '--test_name_pattern=a.CLI.file',
    '--max-old-space-size=4096 --Test-Only',
    '--experimental-test-coverage',
    '--experimental_test_isolation=none',
    '--watch-path=src',
    '--experimental-config-file=node.config.json',
    '--env-file=.env',
    '"--te\\st-only"',
    '--"test-name-pattern=a CLI file"',
    "--'test-only'",
    '--max-old-space-size=4096 "--enable-source-maps"',
    '--require ./preload.cjs',
    '-r ./preload.cjs',
    '--',
  ]) assert.equal(inheritsTestOptions(v), true, v);
  // The sandbox's preload (withStdio in src/stdio.ts), from this checkout or any other, is a quoted value node reads as written.
  assert.equal(inheritsTestOptions(withStdio({}, true)['NODE_OPTIONS']), false);
  assert.equal(inheritsTestOptions('--require="/home/someone/callboard/src/stdio.cjs"'), false, 'another checkout');
  assert.equal(inheritsTestOptions('--require="/a dir/with spaces/src/stdio.cjs" --max-old-space-size=4096'), false);
  assert.equal(inheritsTestOptions('--require="/x/--test-only/src/stdio.cjs"'), false, 'a name inside a value is the value');
  assert.equal(inheritsTestOptions(withStdio({ NODE_OPTIONS: '--test-only' }, true)['NODE_OPTIONS']), true);
  for (const v of [
    '--test-name-pattern="a CLI file"',
    '--require="/x/src/stdio.cjs"--test-only',
    '--require="/x/src/stdio.cjs" "--test-only"',
    '--require="/x/\\"y/stdio.cjs"',
    '--require="/x/src/stdio.cjs',
  ]) assert.equal(inheritsTestOptions(v), true, v);
  for (const v of [undefined, '', '  ', '--max-old-space-size=4096', '--import=./preload.ts  --enable-source-maps', '--disable-warning=ExperimentalWarning', '--stack-trace-limit=50']) {
    assert.equal(inheritsTestOptions(v), false, String(v));
  }
});

test('ownTimes: each file that passed, less what the gate held it; a failed file teaches nothing', () => {
  const ran = [
    { file: '/p/test/a.test.ts', end: 0, ms: 4000.4, failed: false },
    { file: '/p/test/b.test.ts', end: 0, ms: 3000, failed: false },
    { file: '/p/test/c.test.ts', end: 0, ms: 100, failed: true },
    { file: '/p/test/d.test.ts', end: 0, ms: 200, failed: false },
  ];
  const held = new Map([['/p/test/b.test.ts', 2500], ['/p/test/d.test.ts', 900]]);
  const own = ownTimes(ran, held, (f) => f.replace('/p/', ''));
  assert.deepEqual([...own], [['test/a.test.ts', 4000], ['test/b.test.ts', 500], ['test/d.test.ts', 0]]);
});

test('recordTimes keeps each project apart, updates over what was there, and drops files that no longer exist', (t) => {
  const dir = tempDir(t);
  const project = join(dir, 'project');
  mkdirSync(join(project, 'test'), { recursive: true });
  for (const f of ['a', 'b', 'c']) writeFileSync(join(project, 'test', `${f}.test.ts`), '');
  assert.deepEqual(readTimes(dir, 'p'), new Map(), 'nothing recorded yet');

  recordTimes(dir, 'p', project, new Map([['test/a.test.ts', 100], ['test/b.test.ts', 200]]));
  recordTimes(dir, 'q', project, new Map([['test/a.test.ts', 7]]));
  recordTimes(dir, 'p', project, new Map([['test/b.test.ts', 300], ['test/c.test.ts', 50]]));
  assert.deepEqual(readTimes(dir, 'p'), new Map([['test/a.test.ts', 100], ['test/b.test.ts', 300], ['test/c.test.ts', 50]]));
  assert.deepEqual(readTimes(dir, 'q'), new Map([['test/a.test.ts', 7]]));

  // A file removed from the project goes at the next record.
  rmSync(join(project, 'test', 'c.test.ts'));
  recordTimes(dir, 'p', project, new Map([['test/a.test.ts', 150]]));
  assert.deepEqual(readTimes(dir, 'p'), new Map([['test/a.test.ts', 150], ['test/b.test.ts', 300]]));
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(TIMES_FILE)), [TIMES_FILE], 'no temp file left beside it');
});

test('readTimes reads a damaged or foreign file as nothing recorded', (t) => {
  const dir = tempDir(t);
  for (const text of ['{', '[1, 2]', '{"p": 3}', '{"p": {"test/a.test.ts": "slow", "test/b.test.ts": 20}}']) {
    writeFileSync(join(dir, TIMES_FILE), text);
    const got = readTimes(dir, 'p');
    assert.ok(got.size <= 1 && (got.get('test/b.test.ts') ?? 20) === 20, `${text}: ${JSON.stringify([...got])}`);
  }
  // A damaged file is written over whole by the next record.
  writeFileSync(join(dir, TIMES_FILE), '{');
  recordTimes(dir, 'p', dir, new Map([[TIMES_FILE, 5]]));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, TIMES_FILE), 'utf8')), { p: { [TIMES_FILE]: 5 } });
});

test('timesDir: the runtime directory when given; else a directory of this user\'s own under the temp directory, made private, and none when it is not private', (t) => {
  const base = tempDir(t);
  assert.equal(timesDir('/run/user/1000', base), '/run/user/1000');
  const mine = timesDir(undefined, base)!;
  assert.equal(mine, join(base, `callboard-test-times-${process.getuid!()}`));
  assert.equal(statSync(mine).mode & 0o777, 0o700);
  assert.equal(timesDir(undefined, base), mine, 'found again as it was made');
  chmodSync(mine, 0o755);
  assert.equal(timesDir(undefined, base), null, 'open to others: not used');
  rmSync(mine, { recursive: true });
  const elsewhere = join(base, 'elsewhere');
  mkdirSync(elsewhere, { mode: 0o700 });
  symlinkSync(elsewhere, mine);
  assert.equal(timesDir(undefined, base), null, 'a link: not used');
});

test('recordTimes writes through no link, and leaves no temp file when it cannot replace the file', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'x'), '');
  // Links where the file goes, and at a temp name another run could guess (this pid's): what they point at is untouched.
  writeFileSync(join(dir, 'victim'), 'keep');
  symlinkSync(join(dir, 'victim'), join(dir, TIMES_FILE));
  symlinkSync(join(dir, 'victim'), join(dir, `${TIMES_FILE}.${process.pid}.tmp`));
  recordTimes(dir, 'p', dir, new Map([['x', 5]]));
  assert.equal(readFileSync(join(dir, 'victim'), 'utf8'), 'keep');
  rmSync(join(dir, `${TIMES_FILE}.${process.pid}.tmp`));
  assert.ok(lstatSync(join(dir, TIMES_FILE)).isFile());
  assert.deepEqual(readTimes(dir, 'p'), new Map([['x', 5]]));
  // A directory in its place cannot be renamed over: nothing is recorded, and the temp file goes.
  rmSync(join(dir, TIMES_FILE));
  mkdirSync(join(dir, TIMES_FILE, 'inside'), { recursive: true });
  recordTimes(dir, 'p', dir, new Map([['x', 6]]));
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(`${TIMES_FILE}.`)), []);
});

/** What the reporter writes of some events. */
async function reported(events: unknown[]): Promise<FileTime[]> {
  async function* source() {
    yield* events as Parameters<typeof tierTimes>[0] extends AsyncIterable<infer E> ? E[] : never;
  }
  let text = '';
  for await (const chunk of tierTimes(source())) text += chunk;
  return JSON.parse(text) as FileTime[];
}

test('the reporter names each test that failed, and not the suites it is in; a file that failed with no test to name is named itself', async () => {
  const fail = (file: string, name: string, nesting: number, error: Record<string, unknown>) => ({ type: 'test:fail', data: { file, name, nesting, details: { duration_ms: 1, error } } });
  const all = await reported([
    fail('/p/test/helpers.ts', 'declared in a helper', 0, { failureType: 'testCodeFailure' }),
    fail('/p/test/a.test.ts', 'inner', 1, { failureType: 'testCodeFailure', cause: { message: 'expected 1\ngot 2' } }),
    fail('/p/test/a.test.ts', 'outer', 0, { failureType: 'subtestsFailed' }),
    fail('/p/test/a.test.ts', '/p/test/a.test.ts', 0, { failureType: 'testCodeFailure' }),
    fail('/p/test/b.test.ts', '/p/test/b.test.ts', 0, { failureType: 'testCodeFailure' }),
  ]);
  assert.equal(all.length, 2, 'a helper that declares a test is no file of the run');
  const [a, b] = all;
  assert.deepEqual(a!.failures, [{ name: 'inner', message: 'expected 1\ngot 2' }]);
  assert.equal(b!.failed, true);
  assert.equal(b!.failures, undefined);
});

test('on GitHub a run writes one error per failing test, ten at most, the last saying how many more; its text cannot start another command', () => {
  const file = (n: string, failures?: FileTime['failures']): FileTime => ({ file: `/p/test/${n}.test.ts`, end: 0, ms: 0, failed: true, ...(failures ? { failures } : {}) });
  assert.deepEqual(errorAnnotations([file('a', [{ name: 'one: 100%, done', message: 'x\n::set-output name=y::z' }]), file('b'), { ...file('c'), failed: false }], '/p'), [
    '::error title=test/a.test.ts%3A one%3A 100%25%2C done::x%0A::set-output name=y::z',
    '::error title=test/b.test.ts::the file failed, and no test of it is named',
  ]);
  const many = errorAnnotations([file('a', Array.from({ length: 12 }, (_, i) => ({ name: `t${i}`, message: '' })))], '/p');
  assert.equal(many.length, 10);
  assert.equal(many[0], '::error title=test/a.test.ts%3A t0::failed');
  assert.equal(many[9], '::error title=3 more failing tests::the log names them');
});
