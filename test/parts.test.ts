// test/parts.ts: how CI's jobs divide the test files, and the times they are
// divided by. That the workflow runs each part once is in test/ci.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { ROOT, tempDir } from './base.ts';
import { asTimes, fileTimeLine, fileTimesIn, medians, partFiles, PARTS, refresh, split } from './parts.ts';
import { testFiles } from './suite.ts';

const suite = testFiles(ROOT);
const names = (n: number) => Array.from({ length: n }, (_, i) => `test/f${i}.test.ts`);

test('split: for any number of parts, every file is in exactly one, with a time recorded or without', () => {
  const files = names(23);
  // Every third file has no time; one recorded is gone.
  const times = new Map([...files.filter((_, i) => i % 3).map((f, i) => [f, (i + 1) * 100] as const), ['test/gone.test.ts', 9_000_000] as const]);
  for (let n = 1; n <= 30; n++) {
    const parts = split(files, times, n);
    assert.equal(parts.length, n);
    assert.deepEqual(parts.flat().sort(), [...files].sort(), `${n} parts`);
  }
});

test('split: the longest file goes first, each to the part with the least time so far; a file with no time counts as the median', () => {
  const [a, b, c, d, e] = names(5) as [string, string, string, string, string];
  assert.deepEqual(split([a, b, c, d], new Map([[a, 10], [b, 100], [c, 60], [d, 50]]), 2), [[b, a], [c, d]]);
  // e weighs 50, the median of 10, 50, and 100: beside a it leaves b alone.
  assert.deepEqual(split([a, b, c, e], new Map([[a, 10], [b, 100], [c, 50]]), 2).map((p) => p.sort()), [[a, c, e].sort(), [b]].map((p) => p.sort()));
  assert.deepEqual(split([a, b, c], new Map(), 3), [[a], [b], [c]], 'with nothing recorded, the files are spread evenly');
});

test('partFiles: the six parts hold every test file once, four of unit and CLI files, then two of end-to-end files', () => {
  const times = asTimes(readFileSync(join(ROOT, 'test', 'ci-times.json'), 'utf8'));
  const parts = PARTS.map((_, i) => partFiles(i + 1, PARTS.length, suite, times));
  assert.equal(parts.length, 6);
  assert.deepEqual(parts.flat().sort(), suite);
  parts.forEach((files, i) => assert.ok(files.every((f) => basename(f).startsWith('e2e-') === i >= 4), `part ${i + 1}`));
});

test('partFiles refuses another total, a part outside it, and a part with no file', () => {
  const files = [...names(3), 'test/e2e-a.test.ts'];
  assert.throws(() => partFiles(1, 5, suite, new Map()), /6 parts, not 5/);
  for (const n of [0, 7, 1.5, NaN]) assert.throws(() => partFiles(n, 6, suite, new Map()), /no part/);
  assert.deepEqual(partFiles(5, 6, files, new Map()), ['test/e2e-a.test.ts']);
  assert.throws(() => partFiles(6, 6, files, new Map()), /part 6 holds no test file/);
});

test('node test/parts.ts prints a part\'s files, and fails, printing none, when asked for a part there is not', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [join(ROOT, 'test', 'parts.ts'), ...args], { encoding: 'utf8' });
  const ok = run('5', '6');
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.trim().split('\n').every((f) => basename(f).startsWith('e2e-')), ok.stdout);
  for (const args of [['7', '6'], ['1', '5'], ['1'], []]) {
    const bad = run(...args);
    assert.notEqual(bad.status, 0, args.join(' '));
    assert.equal(bad.stdout, '');
  }
});

test('a test in a subdirectory is in one part, of its tier; one in a fixture directory is in none', (t) => {
  const dir = tempDir(t);
  const unit = ['test/a.test.ts', 'test/b.test.ts', 'test/shop/a.test.ts', 'test/shop/cli-a.test.ts'];
  const e2e = ['test/e2e-a.test.ts', 'test/shop/deep/e2e-a.test.ts'];
  for (const f of [...unit, ...e2e, 'test/shop/helper.ts', 'test/fixtures/p/test/x.test.ts', 'test/shop/fixtures/y.test.ts']) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), '');
  }
  writeFileSync(join(dir, 'test', 'ci-times.json'), '{}');
  const parts = PARTS.map((_, i) => {
    const r = spawnSync(process.execPath, [join(ROOT, 'test', 'parts.ts'), String(i + 1), '6'], { encoding: 'utf8', env: { ...process.env, CALLBOARD_TEST_PROJECT: dir } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim().split('\n');
  });
  assert.deepEqual(parts.slice(0, 4).flat().sort(), unit);
  assert.deepEqual(parts.slice(4).flat().sort(), e2e);
});

test('the search for tests opens no fixture directory', (t) => {
  const dir = tempDir(t);
  const closed = ['test/fixtures', 'test/shop/fixtures'].map((d) => join(dir, d));
  for (const d of closed) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, 'test', 'shop', 'a.test.ts'), '');
  for (const d of closed) chmodSync(d, 0);
  try {
    assert.deepEqual(testFiles(dir), ['test/shop/a.test.ts']);
  } finally {
    for (const d of closed) chmodSync(d, 0o700);
  }
});

test('a glob opens no fixture directory either, however it is written', (t) => {
  const dir = tempDir(t);
  for (const d of ['test/fixtures/p/test', 'test/shop/fixtures/q', 'test/shop/deep']) {
    mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, d, 'a.test.ts'), '');
  }
  // In a process of its own, whose node:fs is traced before globSync takes its functions from it.
  const code = `import fs from 'node:fs';
    import { relative } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const [dir, glob, suite] = process.argv.slice(1);
    const opened = [];
    for (const n of ['readdirSync', 'opendirSync']) {
      const real = fs[n];
      fs[n] = (p, ...a) => { opened.push(relative(dir, String(p))); return real(p, ...a); };
    }
    syncBuiltinESMExports();
    const { globbed } = await import(suite);
    const files = globbed(dir, glob);
    console.log(JSON.stringify({ files, opened }));`;
  for (const glob of ['test/**/*.test.ts', './test/**/*.test.ts', `${dir}/test/**/*.test.ts`, 'test/*/*/*.test.ts', '**/*.test.ts']) {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code, dir, glob, join(ROOT, 'test', 'suite.ts')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const { files, opened } = JSON.parse(r.stdout) as { files: string[]; opened: string[] };
    assert.deepEqual(files, ['test/shop/deep/a.test.ts'], glob);
    assert.ok(opened.includes('test/shop/deep'), `${glob}: the trace sees what the glob opens: ${opened.join(', ')}`);
    assert.deepEqual(opened.filter((d) => /(?:^|\/)fixtures(?:\/|$)/.test(d)), [], glob);
  }
});

test('the times a run prints are read back from a CI log, and each file\'s median taken over the runs', () => {
  const log = (ms: number) => [
    'end-to-end (part 5 of 6)\tTests\t2026-12-30T05:52:18.4664198Z Suite took 701s:',
    `end-to-end (part 5 of 6)\tTests\t2026-12-30T05:52:18.4664198Z ${fileTimeLine('test/e2e-a.test.ts', ms)}`,
    '# Subtest: a file time: of nothing',
  ].join('\n');
  assert.deepEqual([...fileTimesIn(log(1234))], [['test/e2e-a.test.ts', 1234]]);
  assert.deepEqual([...medians([10, 500, 30].map((ms) => fileTimesIn(log(ms))))], [['test/e2e-a.test.ts', 30]]);
  assert.deepEqual([...medians([10, 20].map((ms) => fileTimesIn(log(ms))))], [['test/e2e-a.test.ts', 15]]);
});

test('asTimes refuses text that holds no times', () => {
  assert.deepEqual([...asTimes('{"test/a.test.ts": 5}')], [['test/a.test.ts', 5]]);
  for (const bad of ['[]', 'null', '{"test/a.test.ts": "5"}', '{"test/a.test.ts": -1}', 'x']) assert.throws(() => asTimes(bad), bad);
});

test('--refresh takes each file\'s median from the runs that printed times, keeps the time of a file none ran, and drops a file that is gone', (t) => {
  const at = join(tempDir(t), 'ci-times.json');
  const before = '{"test/a.test.ts": 1, "test/b.test.ts": 2, "test/gone.test.ts": 3}';
  writeFileSync(at, before);
  const logs: Record<string, string> = { 7: fileTimeLine('test/a.test.ts', 100), 8: fileTimeLine('test/a.test.ts', 300), 9: 'an old run, which printed no times' };
  const gh = (args: string[]) => (args[1] === 'list' ? JSON.stringify(Object.keys(logs).map((databaseId) => ({ databaseId }))) : logs[args[2]!]!);
  const suite = ['test/a.test.ts', 'test/b.test.ts', 'test/new.test.ts'];
  assert.equal(refresh(at, suite, 10, gh), 'test/ci-times.json: the times of 2 of 3 files, from 2 runs');
  assert.deepEqual(JSON.parse(readFileSync(at, 'utf8')), { 'test/a.test.ts': 200, 'test/b.test.ts': 2 });
  writeFileSync(at, before);
  assert.throws(() => refresh(at, suite, 10, (args) => (args[1] === 'list' ? '[{"databaseId": 9}]' : logs[9]!)), /none of the last 10 passing runs printed/);
  assert.equal(readFileSync(at, 'utf8'), before, 'the times stay as they were');
});
